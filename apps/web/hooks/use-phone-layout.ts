import { useSyncExternalStore } from 'react';

// Keep mouse-driven windows on the desktop UI, even when resized. Include phone landscape.
const phoneQuery = '(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-width: 932px) and (max-height: 500px)';

function subscribe(notify: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(phoneQuery).matches, () => false);
}

// Safari can pan and shrink the visual viewport without resizing the layout viewport.
export function bindPhoneViewport(scroller: HTMLDivElement, following: () => boolean) {
  const surface = scroller.closest<HTMLElement>('[data-phone-viewport]');
  if (!surface) return;
  const viewport = window.visualViewport;
  const resize = () => {
    if (!viewport || Math.abs(viewport.scale - 1) > 0.01) return;
    surface.style.height = viewport.height + 'px';
    surface.style.top = viewport.offsetTop + 'px';
  };
  const observer = new ResizeObserver(() => {
    if (following()) scroller.scrollTop = scroller.scrollHeight;
  });
  resize();
  observer.observe(scroller);
  viewport?.addEventListener('resize', resize);
  viewport?.addEventListener('scroll', resize);
  return () => {
    observer.disconnect();
    viewport?.removeEventListener('resize', resize);
    viewport?.removeEventListener('scroll', resize);
    surface.style.removeProperty('height');
    surface.style.removeProperty('top');
  };
}
