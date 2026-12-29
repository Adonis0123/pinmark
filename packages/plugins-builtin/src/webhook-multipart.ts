import type {
  AnnotationItem,
  AnnotationShape,
  BBoxPct,
  OutputPayload,
  OutputPlugin,
} from '@ua/core';
import { arrowBoundsPct, UNTRUSTED_NOTICE } from '@ua/core';
import { fetchImageWithCors } from './browser-io.js';
import type { PluginConfig } from './config-schema.js';
import { parseConfig } from './config-schema.js';
import { definePluginMeta, named, pluginBase } from './meta.js';
import {
  cleanAsset,
  delivering,
  effectiveMime,
  isOutOfReach,
  optionalImage,
  outputFailure,
} from './output-shared.js';
import { createPixelResolver } from './pixels.js';
import type { PixelResolver } from './ports.js';

export const webhookMultipartMeta = definePluginMeta({
  id: 'webhook-multipart',
  kind: 'output',
  ...named(
    { en: 'Send to a webhook', zh: '发送到 Webhook' },
    {
      en: 'Posts annotations, environment, screenshot and reference images to your address, for tickets or automation.',
      zh: '把标注、环境信息、截图和参考图一起 POST 到你填的网址，用于工单或自动化。',
    },
  ),
  supports: ['sdk', 'extension'],
  capabilities: ['read:clean-image', 'read:redacted-image', 'network'],
  defaultEnabled: false,
  status: 'ready',
  configSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        title: 'Webhook 网址',
        description: '接收端要允许跨域请求（CORS），否则浏览器读不到发送结果，会提示失败。',
        default: '',
        maxLength: 2048,
        format: 'web-url',
      },
      includeCleanImage: {
        type: 'boolean',
        title: '附上未标号的图',
        description: '有遮挡时附的是涂黑后的图。',
        default: true,
      },
      includeCrops: {
        type: 'boolean',
        title: '附上每条标注的局部图',
        default: true,
      },
      timeoutSeconds: {
        type: 'integer',
        title: '超时时间（秒）',
        default: 30,
        minimum: 1,
        maximum: 300,
      },
    },
    required: ['url'],
  },
});

export type WebhookReceipt = { status: number };

/** Percent of the image shown around a pin, enough to recognize the place. */
const PIN_CROP = 24;
const MIN_CROP = 4;

function around(center: number, size: number): { start: number; size: number } {
  return { start: Math.min(Math.max(center - size / 2, 0), 100 - size), size };
}

/** Boxes and arrows keep their area; thin ones are widened because an empty crop cannot be drawn. */
export function cropRegion(shape: AnnotationShape): BBoxPct {
  const { x, y, w, h } =
    shape.kind === 'pin'
      ? { ...shape.pointPct, w: 0, h: 0 }
      : shape.kind === 'arrow'
        ? arrowBoundsPct(shape)
        : shape.bboxPct;
  const least = shape.kind === 'pin' ? PIN_CROP : MIN_CROP;
  const across = w >= least ? { start: x, size: w } : around(x + w / 2, least);
  const down = h >= least ? { start: y, size: h } : around(y + h / 2, least);
  return { x: across.start, y: down.start, w: across.size, h: down.size };
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

type UploadFile = Extract<OutputPayload, { kind: 'multipart' }>['files'][number];

export function createWebhookMultipart(options: {
  config: PluginConfig;
  pixels?: PixelResolver;
  httpFetch?: typeof fetch;
}): OutputPlugin<WebhookReceipt> & { readonly id: 'webhook-multipart' } {
  const { id } = webhookMultipartMeta;
  const pixels = options.pixels ?? createPixelResolver(fetchImageWithCors);
  const { config, errors } = parseConfig(webhookMultipartMeta.configSchema, options.config, {
    enforceRequired: true,
  });

  /** Why the last upload has no picture. The payload has no field for it. */
  let imageError: unknown;

  return {
    ...pluginBase(webhookMultipartMeta),
    kind: 'output',
    label: webhookMultipartMeta.label,
    labels: webhookMultipartMeta.labels,
    imageProblem: () => imageError,
    // The origin alone: webhook paths often contain a secret.
    delivery: () => ({ sendsTo: new URL(String(config.url)).origin }),
    setup() {
      const [problem] = Object.entries(errors);
      if (problem) throw new Error(`Webhook setting "${problem[0]}" is not valid`);
    },
    async format(session, { itemIds, signal }, helpers) {
      const { text, images, attachments } = helpers;
      const items = session.items.filter((item) => !itemIds || itemIds.includes(item.id));
      const isLink = session.frames[0]?.asset.kind === 'url';
      /** Only a picture that is out of reach may be left out; its text still goes. */
      const draw = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
        if (!isLink) return work();
        const result = await optionalImage(work, signal);
        if ('value' in result) return result.value;
        if (!isOutOfReach(result.error)) throw result.error;
        imageError = result.error;
        return undefined;
      };
      imageError = undefined;

      const files: UploadFile[] = [];
      if (config.includeCleanImage === true) {
        const clean = await draw(() => cleanAsset(session, helpers, pixels, signal));
        if (clean?.kind === 'blob') {
          const mime = effectiveMime(clean);
          // Core refuses files without a type. A redrawn image has one, so its identity is kept.
          const blob = clean.blob.type === '' ? new Blob([clean.blob], { type: mime }) : clean.blob;
          files.push({ field: 'image', filename: `image.${EXTENSIONS[mime] ?? 'png'}`, blob });
        }
      }
      const annotated = await draw(() => images.annotated());
      if (annotated) {
        files.push({ field: 'annotated', filename: 'annotated.png', blob: annotated });
        for (const { seq, shape } of config.includeCrops === true ? items : []) {
          const blob = await draw(() => images.crop(cropRegion(shape)));
          if (blob) files.push({ field: `crop-${seq}`, filename: `crop-${seq}.png`, blob });
        }
      }
      const references = attachments.map(({ assetId, seq, index, filename, blob }) => ({
        seq,
        file: { field: `attachment_${seq}_${index}`, filename, blob, assetId },
      }));
      const fieldsOf = (seq: number) =>
        references.filter((entry) => entry.seq === seq).map(({ file }) => file.field);
      return {
        kind: 'multipart',
        metadata: {
          version: 1,
          sessionId: session.id,
          createdAt: new Date(session.createdAt).toISOString(),
          annotations: items.map(({ seq, shape, comment }: AnnotationItem) => ({
            seq,
            position: text.formatShape(shape),
            shape,
            comment,
            ...(fieldsOf(seq).length > 0 && { referenceImages: fieldsOf(seq) }),
          })),
          // Page data goes in through this formatter only: it drops texts hidden by a mask.
          markdown: text.formatAnnotatedMarkdown(session, { itemIds }),
          ...(session.environment && {
            untrusted: { notice: UNTRUSTED_NOTICE, environment: session.environment },
          }),
          images: files.length > 0 ? files.map(({ field }) => field) : 'unavailable',
        },
        files: [...files, ...references.map(({ file }) => file)],
      };
    },
    async deliver(payload, { signal }) {
      if (payload.kind !== 'multipart') throw outputFailure(id, 'Expected a multipart payload');
      const body = new FormData();
      body.append('metadata', JSON.stringify(payload.metadata));
      for (const { field, filename, blob } of payload.files) body.append(field, blob, filename);

      const timeout = AbortSignal.timeout(Number(config.timeoutSeconds) * 1000);
      const send = options.httpFetch ?? fetch;
      const response = await delivering(
        id,
        // Never name the URL here: webhook addresses often contain a secret.
        {
          en: 'The webhook could not be reached (network, CORS or timeout)',
          zh: '连不上 Webhook，可能是网络、跨域限制或超时',
        },
        send(String(config.url), {
          method: 'POST',
          body,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          // A redirect would hand the screenshot to an address the user never entered.
          redirect: 'error',
          signal: AbortSignal.any([signal, timeout]),
        }),
      );
      if (!response.ok) {
        const { status } = response;
        throw outputFailure(id, {
          en: `The webhook answered with HTTP ${status}`,
          zh: `Webhook 返回 HTTP ${status}`,
        });
      }
      return { status: response.status };
    },
  };
}
