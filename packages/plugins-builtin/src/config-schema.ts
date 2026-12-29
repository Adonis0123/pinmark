type FieldBase = { title: string; description?: string };

export type BooleanField = FieldBase & { type: 'boolean'; default: boolean };
export type NumberField = FieldBase & {
  type: 'integer';
  default: number;
  minimum: number;
  maximum: number;
};
export type StringField = FieldBase & {
  type: 'string';
  default: string;
  maxLength: number;
  /** `web-url`: absolute http(s) URL without credentials. */
  format?: 'web-url';
};
export type ChoiceField = FieldBase & {
  type: 'string';
  default: string;
  enum: readonly [string, ...string[]];
  /** Same order as `enum`. */
  enumTitles: readonly string[];
};
export type ConfigField = BooleanField | NumberField | StringField | ChoiceField;

/** Small JSON Schema subset, enough to render and check a settings form. */
export type ConfigSchema = {
  type: 'object';
  properties: Record<string, ConfigField>;
  /** Fields that must not be empty once the plugin is switched on. */
  required?: readonly string[];
};

export type ConfigValue = string | number | boolean;
export type PluginConfig = Record<string, ConfigValue>;
export type ConfigResult = {
  /** Valid values as given, defaults for everything else. */
  config: PluginConfig;
  /** User-facing message per field name. */
  errors: Record<string, string>;
};

export const isChoice = (field: ConfigField): field is ChoiceField => 'enum' in field;

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function checkField(field: ConfigField, value: unknown): string | undefined {
  if (field.type === 'boolean') {
    return typeof value === 'boolean' ? undefined : '必须是开或关';
  }
  if (field.type === 'integer') {
    const { minimum, maximum } = field;
    const ok = Number.isInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
    return ok ? undefined : `请填 ${minimum} 到 ${maximum} 之间的整数`;
  }
  if (typeof value !== 'string') return '必须是文字';
  if (isChoice(field)) return field.enum.includes(value) ? undefined : '请从列表里选一项';
  if (value.length > field.maxLength) return `不能超过 ${field.maxLength} 个字符`;
  if (field.format === 'web-url' && value !== '' && !isWebUrl(value)) {
    return '请填完整的网址，以 http:// 或 https:// 开头，不要带用户名和密码';
  }
  return undefined;
}

/** Unknown keys are dropped. Missing keys take the default without an error unless required. */
export function parseConfig(
  schema: ConfigSchema,
  input: unknown,
  options: { enforceRequired?: boolean } = {},
): ConfigResult {
  const given =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const config: PluginConfig = {};
  const errors: Record<string, string> = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const raw = Object.hasOwn(given, name) ? given[name] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : raw;
    const error = value === undefined ? undefined : checkField(field, value);
    if (error !== undefined) errors[name] = error;
    config[name] =
      value === undefined || error !== undefined ? field.default : (value as ConfigValue);
    if (
      error === undefined &&
      options.enforceRequired === true &&
      schema.required?.includes(name) === true &&
      config[name] === ''
    ) {
      errors[name] = '开启这个插件前必须填写';
    }
  }
  return { config, errors };
}

export const EMPTY_SCHEMA: ConfigSchema = { type: 'object', properties: {} };
