import type { NormalizedAgentEvent } from '../runtime/adapters/types.js';
import type { AgentManagerStore } from '../storage/store.js';
import type { AgentRun, ModelTokens, UsageBreakdown, UsageBucket, UsageProvider, UsageStatistics } from './types.js';

type Counts = Omit<ModelTokens, 'model'>;

function add(target: Counts, source: Counts): void {
  target.input += source.input;
  target.output += source.output;
  target.cached = source.cached === null || target.cached === null ? null : target.cached + source.cached;
}

function delta(current: ModelTokens, before?: ModelTokens): ModelTokens | null {
  if (!before) return current;
  const input = current.input - before.input;
  const output = current.output - before.output;
  if (input < 0 || output < 0) return null;
  const cached = current.cached === null || before.cached === null ? null : current.cached - before.cached;
  return { model: current.model, input, output, cached: cached !== null && cached >= 0 && cached <= input ? cached : null };
}

function snapshotIncrements(provider: AgentRun['provider'], snapshot: ModelTokens[] | undefined, baseline: ModelTokens[] | null) {
  if (!snapshot || !baseline) return;
  // Codex has one thread-wide counter. Claude tracks each model separately.
  const changes = snapshot.map((item) => delta(item,
    provider === 'codex' ? baseline[0] : baseline.find((old) => old.model === item.model)));
  if (changes.every((item) => item !== null)) {
    return changes.filter((item) => !baseline.length || item.input + item.output > 0);
  }
}

/** One collector per Run. Usage is independent of successful message delivery. */
export function runUsageRecorder(store: AgentManagerStore, run: AgentRun, resumeId: string | null) {
  const totals = new Map<string | null, ModelTokens>();
  const seen = new Set<string>();
  const saved = resumeId && run.provider !== 'native-agent' ? store.previousUsageSnapshot(run.id, resumeId) : [];
  let initial: ModelTokens[] | 'process' | null = saved;
  let previous: ModelTokens[] | null | undefined;
  return (report: NormalizedAgentEvent['usage']) => {
    if (!report || (report.id && seen.has(report.id))) return;
    // A CLI can repeat its initialization between turns in the same process.
    if (report.baseline) {
      if (previous === undefined) initial = report.baseline;
      return;
    }
    if (report.id) seen.add(report.id);
    const { snapshot, turn } = report;
    const baseline = previous !== undefined ? previous : initial === 'process' ? [] : initial;
    // Session totals can include external turns. Prefer the CLI's per-result counts.
    const increments = report.increments ?? snapshotIncrements(run.provider, snapshot, baseline) ?? (turn ? [turn] : []);
    for (const item of increments) {
      const model = item.model ?? run.model;
      const current = totals.get(model);
      if (current) add(current, item);
      else totals.set(model, { ...item, model });
    }
    previous = snapshot ?? null;
    // A process-local CLI leaves a previous version's persisted session counters intact.
    store.saveRunUsage(run.id, { tokens: [...totals.values()], snapshot: initial === 'process' ? saved : previous });
  };
}

function dayKey(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function empty(): UsageBucket {
  return { runs: 0, recorded: 0, input: 0, output: 0, cached: 0 };
}

function addRun(bucket: UsageBucket, tokens: ModelTokens[]): void {
  bucket.runs++;
  if (tokens.length) bucket.recorded++;
  for (const item of tokens) add(bucket, item);
}

export function usageStatistics(store: AgentManagerStore, days: 7 | 30, provider?: UsageProvider, now = new Date()): UsageStatistics {
  const daily = new Map<string, UsageBucket>();
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  const end = new Date(first);
  for (let n = 0; n < days; n++) {
    daily.set(dayKey(end), empty());
    end.setDate(end.getDate() + 1);
  }
  const total = empty();
  const requirements = new Map<string, UsageBreakdown>();
  const models = new Map<string, UsageBreakdown>();
  const roles = new Map<string, UsageBreakdown>();
  function group(map: Map<string, UsageBreakdown>, key: string, label: string | null, agent?: UsageProvider) {
    const value = map.get(key) ?? { key, label, ...empty(), ...(agent ? { provider: agent } : {}) };
    map.set(key, value);
    return value;
  }
  for (const row of store.listUsageRecords(first.toISOString(), end.toISOString(), provider)) {
    addRun(total, row.tokens);
    addRun(daily.get(dayKey(new Date(row.startedAt)))!, row.tokens);
    if (!row.tokens.length) continue;
    addRun(group(requirements, row.requirementId, row.title), row.tokens);
    addRun(group(roles, row.role, row.role), row.tokens);
    for (const item of row.tokens) {
      addRun(group(models, JSON.stringify([row.provider, item.model]), item.model, row.provider), [item]);
    }
  }
  const ranked = (map: Map<string, UsageBreakdown>) => [...map.values()].sort((a, b) =>
    b.input + b.output - a.input - a.output || a.key.localeCompare(b.key));
  return {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, total,
    daily: [...daily].map(([date, bucket]) => ({ date, ...bucket })),
    requirements: ranked(requirements), models: ranked(models), roles: ranked(roles),
  };
}
