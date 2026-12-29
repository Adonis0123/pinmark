import { describe, expect, it } from 'vitest';
import type { ConfigSchema } from './index.js';
import { parseConfig } from './index.js';

const schema: ConfigSchema = {
  type: 'object',
  required: ['url'],
  properties: {
    url: { type: 'string', title: 'URL', default: '', maxLength: 30, format: 'web-url' },
    count: { type: 'integer', title: 'Count', default: 5, minimum: 0, maximum: 10 },
    on: { type: 'boolean', title: 'On', default: true },
    mode: { type: 'string', title: 'Mode', default: 'a', enum: ['a', 'b'], enumTitles: ['A', 'B'] },
  },
};
const defaults = { url: '', count: 5, on: true, mode: 'a' };

describe('parseConfig', () => {
  it('returns the defaults for missing or non-object inputs', () => {
    for (const input of [undefined, null, 'x', 3, [], {}]) {
      expect(parseConfig(schema, input), `input=${JSON.stringify(input)}`).toEqual({
        config: defaults,
        errors: {},
      });
    }
  });

  it('keeps valid values, trims text and drops unknown keys', () => {
    const input = { url: ' https://a.example/x ', count: 0, on: false, mode: 'b', extra: 1 };
    expect(parseConfig(schema, input)).toEqual({
      config: { url: 'https://a.example/x', count: 0, on: false, mode: 'b' },
      errors: {},
    });
  });

  it('rejects invalid field values with fallback defaults and enforces required fields only when told', () => {
    const invalidCases: Array<[string, unknown]> = [
      ['count', -1],
      ['count', 11],
      ['count', 1.5],
      ['count', NaN],
      ['count', '3'],
      ['on', 'true'],
      ['mode', 'c'],
      ['url', 'not a url'],
      ['url', 'javascript:alert(1)'],
      ['url', 'https://user:pw@a.example'],
      ['url', `https://a.example/${'x'.repeat(30)}`],
      ['url', 7],
    ];
    for (const [name, value] of invalidCases) {
      const { config, errors } = parseConfig(schema, { [name]: value });
      expect(Object.keys(errors), `${name}=${String(value)}`).toEqual([name]);
      expect(config, `${name}=${String(value)}`).toEqual(defaults);
    }

    expect(parseConfig(schema, { url: '  ' }).errors).toEqual({});
    expect(parseConfig(schema, { url: '  ' }, { enforceRequired: true }).errors).toEqual({
      url: '开启这个插件前必须填写',
    });
  });
});
