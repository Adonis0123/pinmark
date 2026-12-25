import { beforeEach } from 'vitest';

type Grant = (lock: { name: string; mode: 'exclusive' } | null) => unknown;

/**
 * Web Locks as the browser has them, as far as this package uses them: exclusive, `ifAvailable`, and
 * held until the promise of the callback settles. happy-dom has none.
 */
export function fakeLocks() {
  const held = new Set<string>();
  return {
    held,
    async request(name: string, options: { ifAvailable: true }, grant: Grant): Promise<unknown> {
      if (!options.ifAvailable) throw new Error('Only ifAvailable is supported here');
      // The browser answers from another process, never within the call.
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      if (held.has(name)) return grant(null);
      held.add(name);
      try {
        return await grant({ name, mode: 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
  };
}

export function setLocks(locks: ReturnType<typeof fakeLocks> | undefined): void {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
}

beforeEach(() => setLocks(fakeLocks()));
