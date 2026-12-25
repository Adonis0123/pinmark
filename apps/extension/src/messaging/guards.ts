/** Checks a value that crossed a process boundary. Never throws. */
export type Guard<T> = (value: unknown) => value is T;
export type Guarded<G> = G extends Guard<infer T> ? T : never;

type Shape = Record<string, Guard<unknown>>;
type Exact<R extends Shape, O extends Shape> = {
  [K in keyof R]: Guarded<R[K]>;
} & { [K in keyof O]?: Guarded<O[K]> };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const literal =
  <const T extends string | boolean>(...allowed: T[]): Guard<T> =>
  (value): value is T =>
    allowed.includes(value as T);

export const text =
  (max: number, min = 0): Guard<string> =>
  (value): value is string =>
    typeof value === 'string' && value.length >= min && value.length <= max;

export const matching =
  (pattern: RegExp): Guard<string> =>
  (value): value is string =>
    typeof value === 'string' && pattern.test(value);

export const finite =
  (min = -Infinity, max = Infinity): Guard<number> =>
  (value): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

export const positive: Guard<number> = (value): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const list =
  <T>(item: Guard<T>, max: number): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.length <= max && value.every((entry) => item(entry));

export const dictionary =
  <T>(item: Guard<T>, max: number, maxKey: number): Guard<Record<string, T>> =>
  (value): value is Record<string, T> => {
    if (!isRecord(value)) return false;
    const entries = Object.entries(value);
    return entries.length <= max && entries.every(([k, v]) => k.length <= maxKey && item(v));
  };

/** Unknown fields fail the check, so that nothing unexpected travels along. */
export const exact =
  <R extends Shape, O extends Shape = Record<never, never>>(
    required: R,
    optional: O = {} as O,
  ): Guard<Exact<R, O>> =>
  (value): value is Exact<R, O> =>
    isRecord(value) &&
    Object.keys(value).every((k) => Object.hasOwn(required, k) || Object.hasOwn(optional, k)) &&
    Object.entries(required).every(([k, guard]) => Object.hasOwn(value, k) && guard(value[k])) &&
    Object.entries(optional).every(([k, guard]) => value[k] === undefined || guard(value[k]));

export const either =
  <G extends Guard<unknown>[]>(...guards: G): Guard<Guarded<G[number]>> =>
  (value): value is Guarded<G[number]> =>
    guards.some((guard) => guard(value));

export const where =
  <T>(guard: Guard<T>, test: (value: T) => boolean): Guard<T> =>
  (value): value is T =>
    guard(value) && test(value);
