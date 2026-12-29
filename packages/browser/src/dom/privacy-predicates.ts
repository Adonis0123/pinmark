const PASSWORD_AUTOCOMPLETE = new Set(['current-password', 'new-password']);

const TEXT_INPUTS: ReadonlySet<string> = new Set(['', 'text', 'tel', 'number', 'search']);

/**
 * `cardNumber`, `card-number`, `payment[cc_num]`, `cvv2` and the like. Compared word by word, so
 * that `discard-number` is not one of them.
 */
function isCardFieldName(name: string): boolean {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .join(' ');
  return /(?:^| )(?:(?:credit ?)?card ?(?:number|num|no)|cc ?(?:number|num|no)|(?:card ?|cc ?)?(?:cvv|cvc|csc)2?|card ?security ?code|creditcard)(?: |$)/.test(
    words,
  );
}

/** Judged by the markup alone; the value is never read. */
function isCardField(element: Element): boolean {
  const get = (name: string) => element.getAttribute(name)?.trim() ?? '';
  if (element.localName !== 'input' || !TEXT_INPUTS.has(get('type').toLowerCase())) return false;
  if (isCardFieldName(get('name')) || isCardFieldName(get('id'))) return true;
  const maxLength = Number(get('maxlength'));
  return get('inputmode').toLowerCase() === 'numeric' && maxLength >= 16 && maxLength <= 19;
}

/**
 * True for password inputs, payment card inputs, and fields whose `autocomplete` names a card or
 * password token. Inspects markup only; never reads field values.
 */
export function isSensitiveField(element: Element): boolean {
  if (element.localName === 'input' && element.getAttribute('type')?.toLowerCase() === 'password') {
    return true;
  }
  if (isCardField(element)) return true;
  const tokens = element.getAttribute('autocomplete')?.toLowerCase().split(/\s+/) ?? [];
  // A revealed password field has type="text" but keeps its autocomplete value.
  return tokens.some((token) => token.startsWith('cc-') || PASSWORD_AUTOCOMPLETE.has(token));
}

/**
 * True when this element itself is marked private (`[data-private]`, `[data-sensitive]`,
 * `.rr-mask`) or is a sensitive form field. Does not walk ancestors.
 */
export function isPrivateElement(element: Element): boolean {
  return (
    element.hasAttribute('data-private') ||
    element.hasAttribute('data-sensitive') ||
    element.classList.contains('rr-mask') ||
    isSensitiveField(element)
  );
}
