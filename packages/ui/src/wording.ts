import type { OutputDelivery } from '@ua/core';
import type { Strings, Wording } from './strings.js';

/** What the layer says about a delivery. Outputs that do not say where they deliver are taken to send. */
export const wordingFor = (
  delivery: OutputDelivery | undefined,
  { delivery: words }: Strings,
): Wording => (typeof delivery === 'string' ? (words[delivery] ?? words.send) : words.send);

/** Scheme and host of whoever receives the content, never more: the rest can be a secret. */
export function recipientOf(delivery: OutputDelivery | undefined): string | undefined {
  if (typeof delivery !== 'object' || !URL.canParse(delivery.sendsTo)) return undefined;
  const { protocol, origin } = new URL(delivery.sendsTo);
  return protocol === 'https:' || protocol === 'http:' ? origin : undefined;
}

/** What a plugin says in both languages: the label of an output, or why something failed. */
export function ownWords(words: unknown, { language }: Strings): string | undefined {
  if (typeof words !== 'object' || words === null) return undefined;
  const own = (words as Partial<Record<string, unknown>>)[language];
  return typeof own === 'string' && own !== '' ? own : undefined;
}
