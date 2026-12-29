export type PinmarkErrorCode =
  | 'VALIDATION'
  | 'GEOMETRY'
  | 'PLUGIN'
  | 'CAPTURE'
  | 'STORAGE'
  | 'REDACTION'
  | 'OUTPUT';

/** Check `code` instead of `instanceof` when core may be bundled more than once. */
export class PinmarkError extends Error {
  readonly code: PinmarkErrorCode;

  constructor(code: PinmarkErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export type ValidationIssue = { path: string; message: string };

export class ValidationError extends PinmarkError {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super('VALIDATION', issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.issues = issues;
  }
}

export class GeometryError extends PinmarkError {
  constructor(message: string) {
    super('GEOMETRY', message);
  }
}

/** Registration, setup or lookup problem. */
export class PluginError extends PinmarkError {
  readonly pluginId: string | undefined;

  constructor(message: string, pluginId?: string, options?: { cause?: unknown }) {
    super('PLUGIN', message, options);
    this.pluginId = pluginId;
  }
}

export class CaptureError extends PinmarkError {
  readonly pluginId: string;

  constructor(message: string, pluginId: string, options?: { cause?: unknown }) {
    super('CAPTURE', message, options);
    this.pluginId = pluginId;
  }
}

export type StorageOperation =
  | 'saveDraft'
  | 'loadDraft'
  | 'clearDraft'
  | 'pushHistory'
  | 'listHistory'
  | 'purgeExpired';

/** The in-memory session is untouched; tell the user it was not saved locally. */
export class StorageError extends PinmarkError {
  readonly pluginId: string;
  readonly operation: StorageOperation;

  constructor(
    message: string,
    pluginId: string,
    operation: StorageOperation,
    options?: { cause?: unknown },
  ) {
    super('STORAGE', message, options);
    this.pluginId = pluginId;
    this.operation = operation;
  }
}

/** Hard stop: nothing was delivered. Messages never contain the offending value. */
export class RedactionError extends PinmarkError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('REDACTION', message, options);
  }
}

/**
 * An attachment is the very picture that has hidden areas, so sending it would show what they hide.
 * Taking the image off the annotation solves it.
 */
export class HiddenPictureError extends RedactionError {
  /** `seq` of the annotation, or null for an image that no annotation shows. */
  readonly seq: number | null;

  constructor(seq: number | null) {
    super('A reference image is the picture that has redaction masks');
    this.seq = seq;
  }
}

/** The session is untouched; the user can retry or pick another output plugin. */
export class OutputError extends PinmarkError {
  readonly pluginId: string;
  readonly phase: 'format' | 'deliver';

  constructor(
    message: string,
    pluginId: string,
    phase: 'format' | 'deliver',
    options?: { cause?: unknown },
  ) {
    super('OUTPUT', message, options);
    this.pluginId = pluginId;
    this.phase = phase;
  }
}

export function isPinmarkError(error: unknown, code?: PinmarkErrorCode): error is PinmarkError {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    ERROR_CODES.has(error.code) &&
    (code === undefined || error.code === code)
  );
}

const ERROR_CODES: ReadonlySet<string> = new Set<PinmarkErrorCode>([
  'VALIDATION',
  'GEOMETRY',
  'PLUGIN',
  'CAPTURE',
  'STORAGE',
  'REDACTION',
  'OUTPUT',
]);

/** Exhaustiveness guard for discriminated unions; fails at compile time if a variant is unhandled. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}
