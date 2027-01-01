'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Asterisk, RefreshCw, SquareTerminal } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Progress } from '@/components/ui/progress';
import type { AgentManagerClient, ProviderQuotaDto, UsageProvider, UsageStatisticsDto } from '@/lib/agent-manager-client';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const agents = { codex: 'Codex', 'claude-code': 'Claude Code' };
const dimensions = { requirements: 'By requirement', models: 'By model', roles: 'By role' } as const;
type Dimension = keyof typeof dimensions;

function useUsageData<T>(load: (refresh: boolean) => Promise<T>, interval: number, refreshKey: number) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const lastRefreshKey = useRef(refreshKey);

  useEffect(() => {
    let active = true;
    let pending = false;
    async function update(force: boolean) {
      if (pending) return;
      pending = true;
      setLoading(true);
      try {
        const value = await load(force);
        if (active) {
          setData(value);
          setFailed(false);
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        pending = false;
        if (active) setLoading(false);
      }
    }
    void update(refresh > 0 || refreshKey !== lastRefreshKey.current);
    lastRefreshKey.current = refreshKey;
    const timer = window.setInterval(() => { if (!document.hidden) void update(false); }, interval);
    const onVisible = () => { if (!document.hidden) void update(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, refresh, refreshKey, interval]);

  return { data, failed, loading, reload: () => setRefresh((n) => n + 1) };
}

function QuotaCard({ quota }: { quota: ProviderQuotaDto }) {
  const { locale, t } = useI18n();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const isCodex = quota.provider === 'codex';
  const Icon = isCodex ? SquareTerminal : Asterisk;
  const time = (date: string) => new Date(date).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const percentage = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 }) + '%';
  return (
    <article className="min-w-0 rounded-2xl border bg-card p-4 tabular-nums sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('grid size-7 place-items-center rounded-lg', isCodex
          ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-orange-500/10 text-orange-600 dark:text-orange-400')}>
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <h3 className="text-sm font-semibold">{agents[quota.provider]}</h3>
        {quota.status === 'stale' && <Badge variant="secondary">{t('Last known usage')}</Badge>}
        {quota.refreshedAt && <span className="ml-auto text-xs text-muted-foreground">{t('Updated {time}', { time: time(quota.refreshedAt) })}</span>}
      </div>
      {!quota.windows.length && (
        <p className="mt-4 text-xs text-muted-foreground">{t('Quota unavailable. Check CLI sign-in, subscription and CLI version.')}</p>
      )}
      {quota.windows.map(({ minutes, usedPercent, resetsAt }, index) => {
        const label = minutes === 10080 ? t('Weekly limit') : minutes === 300 ? t('5-hour limit')
          : t('{minutes}-minute limit', { minutes });
        const remaining = resetsAt ? Math.ceil((Date.parse(resetsAt) - now) / 60_000) : null;
        const expired = remaining !== null && remaining <= 0;
        const countdown = remaining && remaining > 0 ? new Intl.RelativeTimeFormat(locale, { style: 'short' })
          .format(remaining >= 1440 ? Math.round(remaining / 144) / 10 : remaining >= 60 ? Math.round(remaining / 6) / 10 : remaining,
            remaining >= 1440 ? 'day' : remaining >= 60 ? 'hour' : 'minute') : null;
        return (
          <div key={minutes} className={cn('mt-3 text-xs', index > 0 && 'border-t pt-3')}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <strong className={index === 0 ? 'text-[36px] leading-10 font-semibold tracking-tight' : 'text-base font-semibold'}>
                {expired ? '—' : percentage(usedPercent)}
              </strong>
              <span className="text-muted-foreground">{t('{limit} used', { limit: label })}</span>
              {!expired && <span className="ml-auto">{t('{amount} left', { amount: percentage(100 - usedPercent) })}</span>}
            </div>
            {!expired && (
              <Progress value={usedPercent} aria-label={label} className={cn(
                'my-2 [&_[data-slot=progress-track]]:rounded-sm',
                index === 0 ? '[&_[data-slot=progress-track]]:h-3' : '[&_[data-slot=progress-track]]:h-1.5',
                isCodex ? '[&_[data-slot=progress-indicator]]:bg-blue-500' : '[&_[data-slot=progress-indicator]]:bg-orange-500',
              )} />
            )}
            <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
              <span>{expired ? t('Window ended. Refresh to check the new limit.')
                : resetsAt ? t('Resets {time}', { time: time(resetsAt) }) : t('Reset time unavailable')}</span>
              {countdown && <span>{countdown}</span>}
            </div>
          </div>
        );
      })}
      {quota.windows.length === 1 && [300, 10080].includes(quota.windows[0].minutes) && (
        <div className="mt-3 flex flex-wrap justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
          <span>{quota.windows[0].minutes === 300 ? t('Weekly limit') : t('5-hour limit')}</span>
          <span>{t('Not reported by this account')}</span>
        </div>
      )}
    </article>
  );
}

function DailyTokens({ stats }: { stats: UsageStatisticsDto }) {
  const { locale, t } = useI18n();
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
  const data = stats.daily.map((day) => ({
    ...day,
    input: day.runs > 0 && !day.recorded ? null : day.input,
    output: day.runs > 0 && !day.recorded ? null : day.output,
  }));
  const config = {
    input: { label: t('Input'), color: 'var(--color-blue-500)' },
    output: { label: t('Output'), color: 'var(--color-teal-500)' },
  };
  return (
    <section className="min-w-0 rounded-xl border bg-card p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('Daily tokens')}</h3>
        <div className="flex gap-3 text-xs text-muted-foreground">
          {Object.values(config).map(({ label, color }) => (
            <span key={label} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ backgroundColor: color }} />{label}</span>
          ))}
        </div>
      </div>
      <ChartContainer config={config} className="aspect-auto h-44 w-full" aria-label={t('Daily tokens')}>
        <BarChart data={data} margin={{ top: 6, left: 0, right: 6, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="date" tickFormatter={(date: string) => date.slice(5).replace('-', '/')} tickLine={false}
            axisLine={false} tickMargin={8} minTickGap={14} interval="preserveStartEnd" />
          <YAxis tickFormatter={(n: number) => compact.format(n)} tickLine={false} axisLine={false} width={52} allowDecimals={false} />
          <ChartTooltip filterNull={false} content={({ active, label }) => {
            const day = active ? data.find((d) => d.date === label) : null;
            if (!day) return null;
            return (
              <div className="space-y-1 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-sm">
                <div className="font-semibold">{day.date}</div>
                {day.input !== null && day.output !== null && <>
                  <div>{t('Input')} · {day.input.toLocaleString(locale)}</div>
                  <div>{t('Output')} · {day.output.toLocaleString(locale)}</div>
                  <div>{t('Total tokens')} · {(day.input + day.output).toLocaleString(locale)}</div>
                </>}
                <div className="text-muted-foreground">{t('Usage recorded for {count} of {runs} runs', { count: day.recorded, runs: day.runs })}</div>
              </div>
            );
          }} />
          <Bar dataKey="input" stackId="tokens" fill="var(--color-input)" maxBarSize={52} isAnimationActive={false} />
          <Bar dataKey="output" stackId="tokens" fill="var(--color-output)" maxBarSize={52} radius={[3, 3, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      <p className="mt-2 text-xs text-muted-foreground">{t('Grouped by run start date in {timeZone}.', { timeZone: stats.timeZone })}</p>
    </section>
  );
}

function Ranking({ stats, onOpenRequirement, dimension, setDimension }: {
  stats: UsageStatisticsDto; onOpenRequirement: (id: string) => void;
  dimension: Dimension; setDimension: (dimension: Dimension) => void;
}) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const items = stats[dimension];
  const total = stats.total.input + stats.total.output;
  return (
    <section className="min-w-0">
      <fieldset className="mb-3 flex flex-wrap gap-1" aria-label={t('Group usage by')}>
        {(Object.keys(dimensions) as Dimension[]).map((key) => (
          <Button size="sm" key={key} variant={dimension === key ? 'secondary' : 'ghost'} aria-pressed={dimension === key}
            onClick={() => { setDimension(key); setExpanded(false); }}>
            {t(dimensions[key])}
          </Button>
        ))}
      </fieldset>
      <table className="w-full table-fixed text-right text-xs tabular-nums sm:text-sm">
        <thead className="bg-muted/60 text-xs text-muted-foreground">
          <tr className="[&_th]:px-1.5 [&_th]:py-2 [&_th]:font-medium sm:[&_th]:px-3">
            <th className="rounded-l-lg text-left">{dimension === 'requirements' ? t('Requirement') : dimension === 'roles' ? t('Role') : t('Model')}</th>
            <th className="hidden w-[16%] sm:table-cell">{t('Input')}</th>
            <th className="hidden w-[16%] sm:table-cell">{t('Output')}</th>
            <th className="w-[33%] sm:w-[18%]">{t('Total tokens')}</th>
            <th className="w-[22%] rounded-r-lg sm:w-[15%]">{t('Share')}</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {(expanded ? items : items.slice(0, 10)).map((row) => {
            const amount = row.input + row.output;
            const percent = total ? amount / total * 100 : 0;
            const label = dimension === 'roles' ? t(row.key === 'rd' ? 'RD Agent' : 'Reviewer')
              : row.label ?? t(dimension === 'models' ? 'Unknown model' : 'Cancelled requirement');
            return (
              <tr key={row.key} className="[&_td]:px-1.5 [&_td]:py-3 [&_td]:wrap-anywhere sm:[&_td]:px-3">
                <td className="text-left">
                  {dimension === 'requirements' && row.label
                    ? <button type="button" onClick={() => onOpenRequirement(row.key)} className="cursor-pointer text-left font-medium hover:underline">{label}</button>
                    : <span className="font-medium">{label}</span>}
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {row.provider && agents[row.provider] + ' · '}{t('{count} Runs', { count: row.runs })}
                  </div>
                </td>
                <td className="hidden text-muted-foreground sm:table-cell">{row.input.toLocaleString(locale)}</td>
                <td className="hidden text-muted-foreground sm:table-cell">{row.output.toLocaleString(locale)}</td>
                <td className="font-medium">{amount.toLocaleString(locale)}</td>
                <td>
                  <div className="flex items-center justify-end gap-2">
                    <div className="hidden h-1.5 max-w-24 flex-1 overflow-hidden rounded-full bg-muted md:block">
                      <div className="h-full rounded-full bg-muted-foreground" style={{ width: percent + '%' }} />
                    </div>
                    {total ? percent.toLocaleString(locale, { maximumFractionDigits: 1 }) + '%' : '—'}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {items.length > 10 && <Button className="mt-2" size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}>
        {expanded ? t('Show less') : t('Show all {count}', { count: items.length })}
      </Button>}
    </section>
  );
}

function Statistics({ client, days, provider, refreshKey, onOpenRequirement }: {
  refreshKey: number;
  client: AgentManagerClient; days: 7 | 30; provider: UsageProvider | 'all'; onOpenRequirement: (id: string) => void;
}) {
  const { locale, t } = useI18n();
  const [dimension, setDimension] = useState<Dimension>('requirements');
  const load = useCallback(async () => ({ days, provider, stats: await client.usageStatistics(days, provider) }), [client, days, provider]);
  const { data, failed, reload } = useUsageData(load, 30_000, refreshKey);
  const stats = data?.days === days && data.provider === provider ? data.stats : undefined;
  const total = stats?.total;
  return (
    <div className="space-y-5">
      {failed && <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        {t('Could not update token usage.')}<Button variant="outline" size="xs" onClick={reload}>{t('Refresh')}</Button>
      </div>}
      {!stats || !total ? (!failed && <p className="text-xs text-muted-foreground">{t('Loading…')}</p>) : <>
        <div className="text-xs text-muted-foreground">{t('Usage recorded for {count} of {runs} runs', { count: total.recorded, runs: total.runs })}</div>
        {total.recorded === 0 ? (
          <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
            {total.runs ? t('These runs have no reported token counts.') : t('No Codex or Claude Code runs in this period.')}
          </div>
        ) : <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              [t('Total tokens'), total.input + total.output], [t('Input including cache'), total.input],
              [t('Output'), total.output], [t('Cached input reads'), total.cached],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-xl border bg-card p-3 sm:p-4">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="mt-2 text-lg font-semibold tracking-tight wrap-anywhere tabular-nums sm:text-2xl">
                  {value?.toLocaleString(locale) ?? '—'}
                </div>
              </div>
            ))}
          </div>
          <DailyTokens stats={stats} />
          <Ranking stats={stats} onOpenRequirement={onOpenRequirement} dimension={dimension} setDimension={setDimension} />
        </>}
      </>}
    </div>
  );
}

export default function UsageDashboard({ client, refreshKey, onOpenRequirement }: {
  client: AgentManagerClient; refreshKey: number; onOpenRequirement: (id: string) => void;
}) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<UsageProvider | 'all'>('all');
  const [days, setDays] = useState<7 | 30>(7);
  const load = useCallback((refresh: boolean) => client.usageQuotas(refresh), [client]);
  const { data, loading, failed, reload } = useUsageData(load, 65_000, refreshKey);
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 pt-5 pb-16 lg:px-6">
      <section aria-labelledby="usage-quotas">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 id="usage-quotas" className="text-lg font-semibold tracking-tight">{t('Subscription usage')}</h1>
          <Button size="sm" variant="ghost" disabled={loading} onClick={reload}>
            <RefreshCw className={loading ? 'animate-spin' : ''} data-icon="inline-start" />{t('Refresh quotas')}
          </Button>
        </div>
        {failed && <p role="alert" className="mb-2 text-xs text-destructive">{t('Could not update subscription usage.')}</p>}
        {!data && loading && <p className="text-xs text-muted-foreground">{t('Loading…')}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {data?.providers.map((quota) => <QuotaCard quota={quota} key={quota.provider} />)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t('Account limits include usage outside Code Factory.')}</p>
      </section>
      <section aria-labelledby="usage-tokens">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="usage-tokens" className="text-lg font-semibold tracking-tight">{t('Code Factory tokens')}</h2>
          <div className="flex flex-wrap gap-2">
            <NativeSelect size="sm" aria-label={t('Agent filter')} value={provider}
              onChange={(event) => setProvider(event.target.value as UsageProvider | 'all')}>
              <NativeSelectOption value="all">{t('All Agents')}</NativeSelectOption>
              <NativeSelectOption value="codex">Codex</NativeSelectOption>
              <NativeSelectOption value="claude-code">Claude Code</NativeSelectOption>
            </NativeSelect>
            <NativeSelect size="sm" aria-label={t('Usage period')} value={days}
              onChange={(event) => setDays(event.target.value === '30' ? 30 : 7)}>
              <NativeSelectOption value="7">{t('Last 7 days')}</NativeSelectOption>
              <NativeSelectOption value="30">{t('Last 30 days')}</NativeSelectOption>
            </NativeSelect>
          </div>
        </div>
        <Statistics client={client} provider={provider} days={days} refreshKey={refreshKey} onOpenRequirement={onOpenRequirement} />
      </section>
    </div>
  );
}
