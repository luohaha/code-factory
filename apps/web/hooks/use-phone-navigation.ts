import { useLayoutEffect, useRef, useState } from 'react';
import type { AgentProvider } from '@/lib/agent-manager-client';
import type { RequirementDetailSourceView } from '@/lib/conversation-scroll';
import type { InboxFilter } from '@/lib/phone-inbox';

export type DashboardView = RequirementDetailSourceView | 'usage' | 'inbox';
export type TimeRange = '1d' | '7d' | '30d' | '90d' | 'all';
export type PhoneFilter = 'attention' | 'running' | 'all';

interface Filters {
  query: string;
  provider: AgentProvider | 'all';
  range: TimeRange;
  selection: PhoneFilter | null;
  inbox: InboxFilter;
}

const defaults: Filters = { query: '', provider: 'all', range: 'all', selection: null, inbox: 'pending' };

export function usePhoneNavigation(manager: string, view: DashboardView) {
  const [pages, setPages] = useState<Partial<Record<DashboardView, Filters>>>({});
  const offsets = useRef(new Map<DashboardView, number>());
  const pending = useRef<number | null>(null);
  const filters = pages[view] ?? defaults;

  function update(next: Partial<Filters>) {
    setPages(current => ({ ...current, [view]: { ...(current[view] ?? defaults), ...next } }));
    window.scrollTo(0, 0);
  }

  function leaveFor(next: DashboardView) {
    if (next === view) {
      window.scrollTo(0, 0);
      return;
    }
    offsets.current.set(view, window.scrollY);
    pending.current = offsets.current.get(next) ?? 0;
  }

  useLayoutEffect(() => {
    offsets.current.clear();
    pending.current = null;
  }, [manager]);

  useLayoutEffect(() => {
    const top = pending.current;
    pending.current = null;
    if (top === null) return;
    window.scrollTo(0, top);
    if (window.scrollY >= top - 1) return;
    // Search results and lazy views may not have filled the page yet.
    const observer = new ResizeObserver(() => {
      window.scrollTo(0, top);
      if (window.scrollY >= top - 1) stop();
    });
    const timeout = window.setTimeout(stop, 3000);
    function stop() {
      observer.disconnect();
      window.clearTimeout(timeout);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('wheel', stop);
    }
    observer.observe(document.body);
    window.addEventListener('touchstart', stop, { passive: true });
    window.addEventListener('wheel', stop, { passive: true });
    return stop;
  }, [view, manager]);

  return { filters, update, leaveFor, reset: () => setPages({}) };
}
