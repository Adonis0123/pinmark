export type ViewportSize = { w: number; h: number };

/**
 * Fractional viewport size including the scrollbar gutter, for `CaptureGeometry.cssRect`.
 * `innerWidth`/`innerHeight` are integers and shift points by up to 1 CSS px on zoomed pages.
 */
export function measureViewport(doc: Document = document): ViewportSize {
  const view = doc.defaultView;
  const inner = { w: view?.innerWidth ?? 0, h: view?.innerHeight ?? 0 };
  const probe = doc.createElement('div');
  const content = doc.createElement('div');
  setStyles(probe, {
    all: 'initial',
    position: 'fixed',
    width: '100vw',
    height: '100vh',
    overflow: 'scroll',
    visibility: 'hidden',
    'pointer-events': 'none',
  });
  setStyles(content, { all: 'initial', display: 'block', width: '100%', height: '100%' });
  probe.append(content);
  doc.documentElement.append(probe);
  const outer = probe.getBoundingClientRect();
  const { width, height } = content.getBoundingClientRect();
  probe.remove();
  const { clientWidth, clientHeight } = doc.documentElement;
  return {
    w: viewportSide(outer.width, inner.w, inner.w - clientWidth, outer.width - width),
    h: viewportSide(outer.height, inner.h, inner.h - clientHeight, outer.height - height),
  };
}

function setStyles(element: HTMLElement, styles: Record<string, string>): void {
  for (const [name, value] of Object.entries(styles)) {
    element.style.setProperty(name, value, 'important');
  }
}

/**
 * `measured`, if it is `inner` before rounding. Chrome leaves the scrollbar out of viewport units
 * on pages that always show one, but the screenshot contains it, so it is added again. Any other
 * difference, e.g. from a transform on the page, makes the measurement useless.
 *
 * `scrollbar` is the page's own scrollbar in whole pixels, `exact` one of the same kind with its
 * fraction. The page may style its own one differently, so they have to agree.
 */
function viewportSide(measured: number, inner: number, scrollbar: number, exact: number): number {
  const isClose = (a: number, b: number) => Math.abs(a - b) < 1;
  if (isClose(measured, inner)) return measured;
  if (scrollbar <= 0) return inner;
  const whole = measured + (isClose(exact, scrollbar) ? exact : scrollbar);
  return isClose(whole, inner) ? whole : inner;
}
