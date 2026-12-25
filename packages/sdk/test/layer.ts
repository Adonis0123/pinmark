/** Drives the annotator the way a user does, through its shadow root. */
export const layers = () => document.querySelectorAll('pinmark-annotator');
export const root = () => layers()[0]!.shadowRoot!;
export const button = (text: string) =>
  [...root().querySelectorAll('button')].find((b) => b.textContent === text);

/** Puts one annotation into the middle of a fullscreen image. */
export function addPin(): void {
  root().querySelector('.media img')!.dispatchEvent(new Event('load'));
  const middle = { clientX: innerWidth / 2, clientY: innerHeight / 2 - 32 };
  const init = { ...middle, button: 0, isPrimary: true, pointerId: 1, bubbles: true, composed: true };
  const surface = root().querySelector('.surface')!;
  surface.dispatchEvent(new PointerEvent('pointerdown', init));
  surface.dispatchEvent(new PointerEvent('pointerup', init));
  const field = root().querySelector('textarea')!;
  field.value = 'hi';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
}
