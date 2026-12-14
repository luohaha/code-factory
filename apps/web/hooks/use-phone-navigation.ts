import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentProvider } from '@/lib/agent-manager-client';
import type { RequirementDetailSourceView } from '@/lib/conversation-scroll';
import type { InboxFilter } from '@/lib/phone-inbox';

export type DashboardView = RequirementDetailSourceView | 'usage' | 'inbox';
export const timeRangeOptions = [
  { value: '1d', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
] as const;
export type TimeRange = typeof timeRangeOptions[number]['value'];
export type PhoneFilter = 'attention' | 'running' | 'all';

interface Filters {
  query: string;
  provider: AgentProvider | 'all';
  range: TimeRange;
  selection: PhoneFilter | null;
  inbox: InboxFilter;
}

const defaults: Filters = { query: '', provider: 'all', range: 'all', selection: null, inbox: 'pending' };

function boardRange(key: string | null): TimeRange {
  if (key) {
    try {
      const saved = window.localStorage.getItem(key);
      return timeRangeOptions.find(option => option.value === saved)?.value ?? '7d';
    } catch {
      // The phone can still filter in memory when storage is unavailable.
    }
  }
  return '7d';
}

export function usePhoneNavigation(manager: string | null, view: DashboardView) {
  const [pages, setPages] = useState<Partial<Record<DashboardView, Filters>>>({});
  const offsets = useRef(new Map<DashboardView, number>());
  const pending = useRef<number | null>(null);
  const rangeKey = manager ? 'code-factory.phone-board-range:' + manager : null;
  const boardDefaults = useMemo(() => ({ ...defaults, range: boardRange(rangeKey) }), [rangeKey]);
  const initial = view === 'requirements' ? boardDefaults : defaults;
  const filters = pages[view] ?? initial;

  function update(next: Partial<Filters>) {
    if (view === 'requirements' && next.range && rangeKey) {
      try {
        window.localStorage.setItem(rangeKey, next.range);
      } catch {
        // Keep the selection for the current page even if the write fails.
      }
    }
    setPages(current => ({ ...current, [view]: { ...(current[view] ?? initial), ...next } }));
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
