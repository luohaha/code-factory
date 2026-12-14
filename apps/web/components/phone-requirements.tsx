import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { Activity, ArrowRight, CheckCircle2, ChevronRight, Inbox, Mail, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import type { RequirementDto, SearchResultDto } from '@/lib/agent-manager-client';
import type { PhoneFilter } from '@/hooks/use-phone-navigation';
import type { PhonePreviews } from '@/lib/phone-previews';
import type { InboxFilter, Unread } from '@/lib/phone-inbox';
import type { TranslationKey } from '@/locales/zh-CN';

function needsAttention(item: RequirementDto) {
  return item.status === 'waiting_confirmation' || item.session.state === 'waiting_human' || item.session.state === 'failed';
}

function displayState(item: RequirementDto, sessions: boolean): [TranslationKey, string] {
  if (item.session.state === 'failed') return ['Failed', 'text-rose-700 dark:text-rose-300'];
  if (item.session.state === 'running') return ['Running', 'text-emerald-700 dark:text-emerald-300'];
  if (sessions && item.session.state === 'idle') return ['Idle', 'text-muted-foreground'];
  if (sessions && item.session.state === 'completed') return ['Completed', 'text-muted-foreground'];
  if (!sessions && item.status === 'waiting_confirmation') return ['To confirm', 'text-violet-700 dark:text-violet-300'];
  if (item.session.state === 'waiting_human') return ['Waiting for human', 'text-violet-700 dark:text-violet-300'];
  if (item.status === 'todo') return ['To do', 'text-sky-700 dark:text-sky-300'];
  if (item.status === 'doing') return ['In progress', 'text-amber-700 dark:text-amber-300'];
  return ['Done', 'text-muted-foreground'];
}

// Fetch at most one message per visible row. A preview failure must not block opening the task.
function MessagePreview({ previews, item }: { previews: PhonePreviews; item: RequirementDto }) {
  const ref = useRef<HTMLSpanElement>(null);
  const preview = useSyncExternalStore(
    useCallback(notify => previews.subscribe(item.id, notify), [previews, item.id]),
    () => previews.read(item.id),
    () => '',
  );
  const version = item.updatedAt + ':' + item.session.updatedAt;
  useEffect(() => {
    const node = ref.current;
    if (!node || item.status === 'todo') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void previews.load(item.id, version);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [previews, item.id, item.status, version]);
  return <span ref={ref}>{preview || item.description}</span>;
}

const categories = [
  { key: 'failed', label: 'Failed', icon: TriangleAlert, tone: 'text-rose-700 dark:text-rose-300' },
  { key: 'waiting', label: 'To confirm', icon: CheckCircle2, tone: 'text-violet-700 dark:text-violet-300' },
  { key: 'running', label: 'Running', icon: Activity, tone: 'text-emerald-700 dark:text-emerald-300' },
  { key: 'unread', label: 'Unread', icon: Mail, tone: 'text-sky-700 dark:text-sky-300' },
] as const;

type InboxControls = {
  groups: Record<InboxFilter, RequirementDto[]>;
  filter: InboxFilter;
  select: (value: InboxFilter) => void;
};

function InboxSummary({ groups, filter, select, open }: InboxControls & { open: (id: string) => void }) {
  const { t } = useI18n();
  const current = groups[filter];
  return (
    <div className="px-3 pt-2">
      <div className="grid grid-cols-4 gap-1.5">
        {categories.map(({ key, label, icon: Icon, tone }) => (
          <button type="button" key={key} aria-pressed={key === filter}
            onClick={() => select(key === filter ? 'pending' : key)}
            className="flex min-w-0 flex-col items-center gap-1 rounded-xl border bg-card py-2.5 aria-pressed:border-primary aria-pressed:bg-primary/5">
            <span className={`flex items-center gap-1.5 text-lg leading-6 font-semibold tabular-nums ${tone}`}>
              <Icon className="size-4" />{groups[key].length}
            </span>
            <span className="text-xs">{t(label)}</span>
          </button>
        ))}
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2 pt-2">
        {filter === 'pending' ? (
          <h2 className="pl-1 text-sm font-semibold">{t('Pending and unread')} · {current.length}</h2>
        ) : (
          <Button variant="ghost" className="h-11 px-1.5 text-sm" onClick={() => select('pending')}>
            <X />{t('Clear filter')}
          </Button>
        )}
        {current[0] && (
          <Button variant="ghost" className="h-11 px-1.5 text-sm" onClick={() => open(current[0].id)}>
            {t('Open first')}<ArrowRight />
          </Button>
        )}
      </div>
    </div>
  );
}

export function PhoneRequirements({ previews, items, matches, searching, loading, onOpen, age, selection, onSelect, sessions, unread, inbox }: {
  previews: PhonePreviews;
  unread: Unread;
  inbox?: InboxControls;
  selection: PhoneFilter | null;
  onSelect: (filter: PhoneFilter) => void;
  sessions?: {
    configuration: (item: RequirementDto) => string;
    identifiers: (item: RequirementDto) => string;
    onRetry: (id: string) => void;
    busyId: string | null;
    offline: boolean;
  };
  items: RequirementDto[];
  matches: ReadonlyMap<string, SearchResultDto> | null;
  searching: boolean;
  loading: boolean;
  onOpen: (id: string) => void;
  age: (updatedAt: string) => string;
}) {
  const { t } = useI18n();
  const attention = items.filter(needsAttention);
  const running = items.filter(item => item.session.state === 'running');
  const selected = matches ? 'all' : selection ?? (attention.length ? 'attention' : running.length ? 'running' : 'all');
  const filters: { key: PhoneFilter; name: TranslationKey; rows: RequirementDto[] }[] = [
    { key: 'attention', name: 'Needs attention', rows: attention },
    { key: 'running', name: 'Running', rows: running },
    { key: 'all', name: 'All', rows: items },
  ];
  const priority = (item: RequirementDto) => needsAttention(item) ? 0 : item.session.state === 'running' ? 1 : 2;
  const rows = inbox ? inbox.groups[inbox.filter] : (filters.find(filter => filter.key === selected)?.rows ?? []).slice().sort((a, b) =>
    sessions
      ? priority(a) - priority(b) || b.session.updatedAt.localeCompare(a.session.updatedAt)
      : b.updatedAt.localeCompare(a.updatedAt));
  return (
    <>
      {inbox ? <InboxSummary {...inbox} open={onOpen} /> : !matches && (
        <div className="grid grid-cols-[1.3fr_1fr_0.85fr] gap-1 border-b bg-card px-3 pb-2">
          {filters.map(({ key, name, rows }) => (
            <Button key={key} variant={selected === key ? 'default' : 'ghost'} aria-pressed={selected === key}
              className="h-11 min-w-0 gap-1 px-1 text-[13px]" onClick={() => onSelect(key)}>
              {t(name)} <span className="text-xs tabular-nums opacity-80">{rows.length}</span>
            </Button>
          ))}
        </div>
      )}
      <div className={inbox ? 'px-3 pb-3 pt-1' : 'p-3'}>
        {rows.length ? (
          <div className="divide-y overflow-hidden rounded-2xl border bg-card">
            {rows.map(item => {
              const [label, color] = displayState(item, !!sessions);
              const match = matches?.get(item.id);
              const count = unread.get(item.id)?.length ?? 0;
              return (
                <article key={item.id}>
                  <button type="button" onClick={() => onOpen(item.id)}
                    className="relative block w-full min-w-0 px-4 py-3 text-left [overflow-wrap:anywhere] active:bg-muted">
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className={`inline-flex items-center gap-1.5 font-medium ${color}`}>
                        {item.session.state === 'failed' ? <TriangleAlert className="size-3.5" /> : <span className="size-2 rounded-full bg-current" />}
                        {t(label)}
                      </span>
                      <span>·</span><span className="min-w-0 truncate">{sessions ? sessions.configuration(item) : item.provider}</span>
                      <span className="ml-auto flex shrink-0 items-center gap-2">
                        {age(sessions ? item.session.updatedAt : item.updatedAt)}
                        {count > 0 && (
                          <span className="min-w-5 rounded-full bg-sky-700 px-1.5 text-center leading-5 font-semibold text-white">
                            <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
                            <span className="sr-only">{t('{count} unread messages', { count })}</span>
                          </span>
                        )}
                      </span>
                    </span>
                    <h3 className="mt-1 line-clamp-2 pr-4 text-base leading-snug font-semibold">{item.title}</h3>
                    <span className="mt-1 line-clamp-2 pr-4 text-sm leading-5 text-muted-foreground">
                      {match ? match.excerpt || match.title : item.session.lastError || <MessagePreview previews={previews} item={item} />}
                    </span>
                    {sessions && <span className="mt-1.5 block truncate font-mono text-xs text-muted-foreground">{sessions.identifiers(item)}</span>}
                    <ChevronRight className="absolute top-1/2 right-2 size-4 text-muted-foreground" />
                  </button>
                  {sessions && item.session.state === 'failed' && (
                    <div className="px-4 pb-3">
                      <Button variant="outline" className="h-11 w-full" disabled={sessions.offline || sessions.busyId === item.id}
                        onClick={() => sessions.onRetry(item.id)}>
                        <RotateCcw />{t('Retry original Session')}
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
            <Inbox className="size-7" />
            {t(loading || searching ? 'Loading…' : sessions ? 'No Sessions'
              : inbox && !matches && inbox.filter === 'pending' ? 'All caught up' : 'No requirements')}
            {!inbox && !matches && selected !== 'all' && <Button variant="outline" className="h-11" onClick={() => onSelect('all')}>{t(sessions ? 'Show all sessions' : 'Show all requirements')}</Button>}
          </div>
        )}
      </div>
    </>
  );
}
