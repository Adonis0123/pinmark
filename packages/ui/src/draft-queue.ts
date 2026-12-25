import type { PluginHost } from '@ua/core';

const tails = new WeakMap<PluginHost, Map<string, Promise<void>>>();

/**
 * Runs `write` after every earlier write for the same draft. The queue belongs to the host and not
 * to one layer: a closed layer may still be writing when the next one opens, and its late save must
 * not replace a newer draft or bring back a cleared one.
 */
export function writeInOrder<T>(
  pluginHost: PluginHost,
  scopeKey: string,
  write: () => Promise<T>,
): Promise<T> {
  const queue = tails.get(pluginHost) ?? new Map<string, Promise<void>>();
  tails.set(pluginHost, queue);
  const run = (queue.get(scopeKey) ?? Promise.resolve()).then(write);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queue.set(scopeKey, tail);
  void tail.then(() => {
    if (queue.get(scopeKey) === tail) queue.delete(scopeKey);
  });
  return run;
}
