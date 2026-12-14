import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import type { AgentManagerClient } from '@/lib/agent-manager-client';
import { emptyUnread, PhoneInbox } from '@/lib/phone-inbox';

const subscribeToNothing = () => () => {};
const empty = () => emptyUnread;

export function usePhoneInbox(enabled: boolean, client: AgentManagerClient) {
  const inbox = useMemo(() => enabled ? new PhoneInbox(client.baseUrl) : null, [enabled, client]);
  const unread = useSyncExternalStore(inbox?.subscribe ?? subscribeToNothing, inbox?.getSnapshot ?? empty, empty);
  useEffect(() => {
    if (!inbox) return;
    window.addEventListener('storage', inbox.onStorage);
    return () => window.removeEventListener('storage', inbox.onStorage);
  }, [inbox]);
  return { inbox, unread };
}

export function usePhoneReading(
  inbox: PhoneInbox | null,
  id: string | undefined,
  viewportRef: RefObject<HTMLDivElement | null>,
  ready: boolean,
  latest: number | undefined,
) {
  // Keep the divider in place after the visible messages become read.
  const [divider, setDivider] = useState<number | null>(null);
  const [positioned, setPositioned] = useState(false);
  const align = useCallback((sequence: number) => {
    const viewport = viewportRef.current;
    const target = viewport?.querySelector<HTMLElement>('[data-message-sequence="' + sequence + '"]');
    if (!viewport || !target) return false;
    viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 10;
    return true;
  }, [viewportRef]);
  // Account for the divider's height before paint, including short conversations
  // where the scroll position is clamped at the bottom.
  useLayoutEffect(() => {
    if (divider) align(divider);
  }, [align, divider]);
  const positionUnread = useCallback(() => {
    if (!inbox || !id) return false;
    setPositioned(true);
    const first = inbox.getSnapshot().get(id)?.[0];
    if (!first || !align(first)) return false;
    setDivider(first);
    return true;
  }, [id, inbox, align]);

  useEffect(() => {
    if (!ready || !positioned || !inbox || !id || !latest) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let timer: number;
    const markVisible = () => {
      if (document.visibilityState !== 'visible' || !viewport.clientHeight || viewport.closest('[inert]')) return;
      const bounds = viewport.getBoundingClientRect();
      const nodes = viewport.querySelectorAll<HTMLElement>('[data-message-sequence]');
      for (let i = nodes.length - 1; i >= 0; i--) {
        const rect = nodes[i].getBoundingClientRect();
        if (rect.bottom <= bounds.bottom + 2 && rect.bottom > bounds.top) {
          inbox.readThrough(id, Number(nodes[i].dataset.messageSequence));
          break;
        }
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(markVisible, 250);
    };
    schedule();
    viewport.addEventListener('scroll', schedule);
    document.addEventListener('visibilitychange', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      viewport.removeEventListener('scroll', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [id, inbox, latest, positioned, ready, viewportRef]);

  return { divider, positionUnread };
}
