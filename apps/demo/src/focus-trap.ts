/**
 * Behaves like Radix: focus that leaves the card is pulled back, a pointer press outside closes
 * it, and Escape closes it from a capturing listener on `document`.
 */
export function openTrap(layer: HTMLElement, card: HTMLElement): void {
  const life = new AbortController();
  const { signal } = life;
  const close = () => {
    life.abort();
    layer.hidden = true;
  };
  layer.hidden = false;
  card.focus();
  document.addEventListener(
    'focusin',
    (event) => {
      if (!(event.target instanceof Node) || !card.contains(event.target)) card.focus();
    },
    { signal },
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target instanceof Node && !card.contains(event.target)) close();
    },
    { signal },
  );
  document.addEventListener('keydown', (event) => event.key === 'Escape' && close(), {
    capture: true,
    signal,
  });
  card.querySelector('[data-close]')?.addEventListener('click', close, { signal });
}
