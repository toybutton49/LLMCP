import { useLayoutEffect } from 'react';

const VIEWPORT_HEIGHT_PROPERTY = '--visual-viewport-height';
const VIEWPORT_TOP_PROPERTY = '--visual-viewport-top';

function finiteViewportValue(value: number | undefined, fallback: number, allowZero = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return allowZero ? Math.max(0, value) : Math.max(1, value);
}

export function syncDynamicViewportVariables(
  root: HTMLElement,
  viewport: Pick<Window, 'innerHeight' | 'visualViewport'>
) {
  const height = finiteViewportValue(viewport.visualViewport?.height, viewport.innerHeight);
  const top = finiteViewportValue(viewport.visualViewport?.offsetTop, 0, true);

  root.style.setProperty(VIEWPORT_HEIGHT_PROPERTY, `${height}px`);
  root.style.setProperty(VIEWPORT_TOP_PROPERTY, `${top}px`);
}

export function useDynamicViewport() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    let animationFrame: number | null = null;

    const sync = () => syncDynamicViewportVariables(root, window);
    const scheduleSync = () => {
      if (animationFrame !== null) return;
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = null;
        sync();
      });
    };

    sync();
    window.addEventListener('resize', scheduleSync);
    window.addEventListener('orientationchange', scheduleSync);
    window.addEventListener('pageshow', scheduleSync);
    viewport?.addEventListener('resize', scheduleSync);
    viewport?.addEventListener('scroll', scheduleSync);

    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      window.removeEventListener('pageshow', scheduleSync);
      viewport?.removeEventListener('resize', scheduleSync);
      viewport?.removeEventListener('scroll', scheduleSync);
      root.style.removeProperty(VIEWPORT_HEIGHT_PROPERTY);
      root.style.removeProperty(VIEWPORT_TOP_PROPERTY);
    };
  }, []);
}
