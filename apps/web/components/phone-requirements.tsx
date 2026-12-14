import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Inbox, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import type { AgentManagerClient, RequirementDto, SearchResultDto } from '@/lib/agent-manager-client';
import type { TranslationKey } from '@/locales/zh-CN';

type Filter = 'attention' | 'running' | 'all';

function needsAttention(item: RequirementDto) {
  return item.status === 'waiting_confirmation' || item.session.state === 'waiting_human' || item.session.state === 'failed';
}

function displayState(item: RequirementDto): [TranslationKey, string] {
  if (item.session.state === 'failed') return ['Failed', 'text-rose-700 dark:text-rose-300'];
  if (item.session.state === 'running') return ['Running', 'text-emerald-700 dark:text-emerald-300'];
  if (item.status === 'waiting_confirmation') return ['To confirm', 'text-violet-700 dark:text-violet-300'];
  if (item.session.state === 'waiting_human') return ['Waiting for human', 'text-violet-700 dark:text-violet-300'];
  if (item.status === 'todo') return ['To do', 'text-sky-700 dark:text-sky-300'];
  if (item.status === 'doing') return ['In progress', 'text-amber-700 dark:text-amber-300'];
  return ['Done', 'text-muted-foreground'];
}

// Fetch at most one message per visible row. A preview failure must not block opening the task.
function MessagePreview({ client, item }: { client: AgentManagerClient; item: RequirementDto }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState('');
  useEffect(() => {
    const node = ref.current;
    if (!node || item.status === 'todo') return;
    let cancelled = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void client.listMessagePage(item.id, { limit: 1 }).then(({ items }) => {
        const last = items.at(-1);
        if (!cancelled && last?.requirementId === item.id) {
          setPreview(last.body.trim().slice(0, 240) || last.attachments[0]?.fileName || '');
        }
      }).catch(() => { /* Keep the description when the preview is unavailable. */ });
    });
    observer.observe(node);
    return () => { cancelled = true; observer.disconnect(); };
  }, [client, item.id, item.status, item.updatedAt]);
  return <span ref={ref}>{preview || item.description}</span>;
}

export function PhoneRequirements({ client, items, matches, searching, loading, onOpen, age }: {
  client: AgentManagerClient;
  items: RequirementDto[];
  matches: ReadonlyMap<string, SearchResultDto> | null;
  searching: boolean;
  loading: boolean;
  onOpen: (id: string) => void;
  age: (updatedAt: string) => string;
}) {
  const { t } = useI18n();
  const [selection, setSelection] = useState<Filter | null>(null);
  const attention = items.filter(needsAttention);
  const running = items.filter(item => item.session.state === 'running');
  const selected = matches ? 'all' : selection ?? (attention.length ? 'attention' : running.length ? 'running' : 'all');
  const filters: { key: Filter; name: TranslationKey; rows: RequirementDto[] }[] = [
    { key: 'attention', name: 'Needs attention', rows: attention },
    { key: 'running', name: 'Running', rows: running },
    { key: 'all', name: 'All', rows: items },
  ];
  const rows = (filters.find(filter => filter.key === selected)?.rows ?? [])
    .slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <>
      {!matches && (
        <div className="grid grid-cols-[1.3fr_1fr_0.85fr] gap-1 border-b bg-card px-3 pb-2">
          {filters.map(({ key, name, rows }) => (
            <Button key={key} variant={selected === key ? 'default' : 'ghost'} aria-pressed={selected === key}
              className="h-11 min-w-0 gap-1 px-1 text-[13px]" onClick={() => setSelection(key)}>
              {t(name)} <span className="text-xs tabular-nums opacity-80">{rows.length}</span>
            </Button>
          ))}
        </div>
      )}
      <div className="p-3">
        {rows.length ? (
          <div className="divide-y overflow-hidden rounded-2xl border bg-card">
            {rows.map(item => {
              const [label, color] = displayState(item);
              const match = matches?.get(item.id);
              return (
                <article key={item.id}>
                  <button type="button" onClick={() => onOpen(item.id)}
                    className="relative block w-full min-w-0 px-4 py-3 text-left [overflow-wrap:anywhere] active:bg-muted">
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className={`inline-flex items-center gap-1.5 font-medium ${color}`}>
                        {item.session.state === 'failed' ? <TriangleAlert className="size-3.5" /> : <span className="size-2 rounded-full bg-current" />}
                        {t(label)}
                      </span>
                      <span>·</span>{item.provider}
                      <span className="ml-auto">{age(item.updatedAt)}</span>
                    </span>
                    <h3 className="mt-1 line-clamp-2 pr-4 text-base leading-snug font-semibold">{item.title}</h3>
                    <span className="mt-1 line-clamp-2 pr-4 text-sm leading-5 text-muted-foreground">
                      {match ? match.excerpt || match.title : item.session.lastError || <MessagePreview client={client} item={item} />}
                    </span>
                    <ChevronRight className="absolute top-1/2 right-2 size-4 text-muted-foreground" />
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
            <Inbox className="size-7" />
            {t(loading || searching ? 'Loading…' : 'No requirements')}
            {!matches && selected !== 'all' && <Button variant="outline" className="h-11" onClick={() => setSelection('all')}>{t('Show all requirements')}</Button>}
          </div>
        )}
      </div>
    </>
  );
}
