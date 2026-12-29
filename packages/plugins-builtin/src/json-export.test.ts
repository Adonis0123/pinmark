import type { OutputPayload } from '@ua/core';
import { addItem, setEnvironment } from '@ua/core';
import { describe, expect, it, vi } from 'vitest';
import { blobAsset, ENV, fakeClipboard, hostWith, mediaSession, pinned } from '../test/helpers.js';
import { createJsonExport, jsonExportMeta } from './index.js';

const ID = 'json-export';
const NOW = () => new Date(2026, 11, 24, 9, 5, 7).getTime();
const EXPECTED_NAME = 'pinmark-annotations-20261224T090507.json';

type JsonPayload = Extract<OutputPayload, { kind: 'json' }>;

describe('json-export', () => {
  it('matches catalog metadata and bilingual labels', () => {
    expect(jsonExportMeta).toMatchObject({
      id: ID,
      kind: 'output',
      label: '结构化 JSON',
      labels: { en: 'Structured JSON', zh: '结构化 JSON' },
      supports: ['sdk', 'extension'],
      capabilities: [],
      defaultEnabled: true,
      status: 'ready',
    });
  });

  it('formats redacted structured JSON, preserves user comments, and includes arrow dom/toDom', async () => {
    const clipboard = fakeClipboard();
    const host = await hostWith([createJsonExport({ clipboard, now: NOW })]);

    let session = setEnvironment(pinned(mediaSession(blobAsset()), '把按钮移到右边 token=user-note'), ENV);
    session = addItem(session, {
      shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 60, y: 40 }, bend: 15 },
      comment: '对齐到右侧卡片',
    });
    session = {
      ...session,
      items: session.items.map((item, idx) =>
        idx === 1
          ? {
              ...item,
              enrichment: {
                dom: {
                  status: 'matched' as const,
                  capturedAt: 1,
                  matches: [
                    {
                      tagName: 'button',
                      cssSelector: '#from',
                      confidence: 'high' as const,
                      textSnippet: 'Contact alice@example.com with bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
                    },
                  ],
                },
                toDom: {
                  status: 'matched' as const,
                  capturedAt: 1,
                  matches: [{ tagName: 'section', cssSelector: '#to-card', confidence: 'high' as const }],
                },
              },
            }
          : item,
      ),
    };

    const prepared = await host.prepareOutput(ID, session);
    expect(prepared.payload.kind).toBe('json');
    const payload = prepared.payload as JsonPayload;
    expect(payload.filename).toBe(EXPECTED_NAME);

    const annotations = payload.data.annotations as Array<Record<string, unknown>>;
    expect(annotations).toHaveLength(2);
    // User comment stays verbatim even when containing token-like text.
    expect(annotations[0]).toMatchObject({
      seq: 1,
      comment: '把按钮移到右边 token=user-note',
    });
    // Arrow shape includes both dom and toDom with secrets redacted.
    expect(annotations[1]).toMatchObject({
      seq: 2,
      comment: '对齐到右侧卡片',
      shape: { kind: 'arrow', fromPct: { x: 10, y: 20 }, toPct: { x: 60, y: 40 }, bend: 15 },
      toDom: { status: 'matched', matches: [{ cssSelector: '#to-card' }] },
    });
    const serialized = JSON.stringify(payload.data);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(payload.data.environment).toMatchObject({ title: 'PAGE-TITLE' });

    // Deliver copies pretty-printed JSON synchronously before returning.
    const work = host.deliverOutput(prepared);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(await work).toEqual({ action: 'copy-json' });
    expect(clipboard.writeText).toHaveBeenCalledWith(JSON.stringify(payload.data, null, 2));
  });

  it('respects itemIds selection and hides text under redaction masks', async () => {
    const clipboard = fakeClipboard();
    const host = await hostWith([createJsonExport({ clipboard, now: NOW })]);
    let session = pinned(mediaSession(blobAsset(), [{ x: 80, y: 80, w: 10, h: 10 }]));
    session = addItem(session, {
      shape: { kind: 'pin', pointPct: { x: 10, y: 10 } },
      comment: 'Second item',
    });
    session.items[0]!.enrichment = {
      dom: {
        status: 'matched',
        capturedAt: 1,
        matches: [{ tagName: 'p', cssSelector: '#balance', confidence: 'high', textSnippet: '$99,000' }],
      },
    };

    const all = (await host.prepareOutput(ID, session)).payload as JsonPayload;
    expect(JSON.stringify(all.data)).not.toContain('$99,000');

    const subset = (
      await host.prepareOutput(ID, session, { itemIds: [session.items[1]!.id] })
    ).payload as JsonPayload;
    expect(subset.data.annotations).toHaveLength(1);
    expect((subset.data.annotations as Array<{ seq: number }>)[0]?.seq).toBe(2);
  });

  it('downloads JSON file when configured or chosen via chooseAction, and reports delivery mode', async () => {
    const clipboard = fakeClipboard();
    const saveFile = vi.fn();
    const state: { action?: string } = {};
    const plugin = createJsonExport({
      clipboard,
      saveFile,
      config: { action: 'download' },
      chooseAction: () => state.action,
      now: NOW,
    });
    expect(plugin.delivery?.()).toBe('download');

    const host = await hostWith([plugin]);
    const receipt = await host.runOutput(ID, pinned(mediaSession()));
    expect(receipt).toEqual({ action: 'download', filename: EXPECTED_NAME });
    expect(saveFile).toHaveBeenCalledTimes(1);
    const [blob, filename] = saveFile.mock.calls[0]!;
    expect(filename).toBe(EXPECTED_NAME);
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toContain('application/json');
    expect(JSON.parse(await (blob as Blob).text())).toMatchObject({ version: 1 });
    expect(clipboard.writeText).not.toHaveBeenCalled();

    // Runtime action override wins over configured action.
    state.action = 'copy-json';
    expect(plugin.delivery?.()).toBe('clipboard');
    expect(await host.runOutput(ID, pinned(mediaSession()))).toEqual({ action: 'copy-json' });
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
  });

  it('never gets its timestamp filename redacted as a card number across consecutive seconds', async () => {
    const clipboard = fakeClipboard();
    const base = new Date(2026, 11, 24, 9, 5, 0).getTime();
    for (let sec = 0; sec < 10; sec++) {
      const host = await hostWith([createJsonExport({ clipboard, now: () => base + sec * 1000 })]);
      const { payload } = await host.prepareOutput(ID, mediaSession());
      expect((payload as JsonPayload).filename).toBe(
        `pinmark-annotations-20261224T09050${sec}.json`,
      );
    }
  });

  it('reports bilingual output errors when copy or download fails', async () => {
    const clipboard = fakeClipboard();
    clipboard.writeText.mockRejectedValue(new Error('denied'));
    const copyHost = await hostWith([createJsonExport({ clipboard })]);
    await expect(copyHost.runOutput(ID, mediaSession())).rejects.toMatchObject({
      code: 'OUTPUT',
      phase: 'deliver',
      cause: {
        code: 'OUTPUT',
        pluginId: ID,
        wordings: { en: expect.any(String), zh: expect.any(String) },
      },
    });

    const saveFile = vi.fn(() => {
      throw new Error('blocked');
    });
    const dlHost = await hostWith([createJsonExport({ saveFile, config: { action: 'download' } })]);
    await expect(dlHost.runOutput(ID, mediaSession())).rejects.toMatchObject({
      code: 'OUTPUT',
      phase: 'deliver',
      cause: {
        code: 'OUTPUT',
        pluginId: ID,
        wordings: { en: expect.any(String), zh: expect.any(String) },
      },
    });
  });
});
