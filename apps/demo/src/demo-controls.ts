import type { AnnotatorPlugin, ImageCompositor, OutputPayload } from '@ua/core';

/** Switches that make slow and failing states reproducible with the real plugins. */
export const controls = { slow: false, failDelivery: false };

const SLOW_MS = 3000;

export function pace(signal: AbortSignal): Promise<void> {
  if (!controls.slow) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, SLOW_MS);
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), {
      once: true,
    });
  });
}

export type Show = (label: string, payload: OutputPayload) => void;

/** Delays captures, can refuse deliveries, and shows what a finished delivery sent. */
export function withDemoControls(plugin: AnnotatorPlugin, show: Show): AnnotatorPlugin {
  if (plugin.kind === 'capture') {
    return {
      ...plugin,
      capture: async (target, signal) => {
        const result = await plugin.capture(target, signal);
        await pace(signal);
        return result;
      },
    };
  }
  if (plugin.kind !== 'output') return plugin;
  return {
    ...plugin,
    // Not async up front: outputs write to the clipboard and need the click that called them.
    deliver: (payload, options) => {
      if (controls.failDelivery) return Promise.reject(new Error('demo endpoint answered 503'));
      return plugin.deliver(payload, options).then(async (result) => {
        await pace(options.signal);
        show(plugin.label, plugin.outgoing?.(payload) ?? payload);
        return result;
      });
    },
  };
}

export function withSlowDrawing(compositor: ImageCompositor): ImageCompositor {
  const slowly =
    <T extends { signal: AbortSignal }>(draw: (input: T) => Promise<Blob>) =>
    async (input: T) => {
      await pace(input.signal);
      return draw(input);
    };
  return {
    redact: slowly(compositor.redact),
    annotate: slowly(compositor.annotate),
    crop: slowly(compositor.crop),
  };
}
