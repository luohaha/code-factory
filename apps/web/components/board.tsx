import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

import type { RequirementStatus, SessionState } from '@/lib/agent-manager-client';
import { useI18n } from '@/lib/i18n';
import type { TranslationKey } from '@/locales/zh-CN';

export const tones = {
  neutral: 'text-muted-foreground',
  active: 'text-blue-700 dark:text-blue-300',
  waiting: 'text-amber-800 dark:text-amber-300',
  success: 'text-emerald-700 dark:text-emerald-300',
  failed: 'text-rose-700 dark:text-rose-300',
  merged: 'text-violet-700 dark:text-violet-300',
};

export const requirementLabel: Record<RequirementStatus, TranslationKey> = {
  todo: 'To do',
  doing: 'In progress',
  waiting_confirmation: 'Awaiting confirmation',
  done: 'Done',
  cancelled: 'Cancelled',
};

export const sessionLabel: Record<SessionState, TranslationKey> = {
  idle: 'Idle',
  running: 'Running',
  waiting_human: 'Waiting for human',
  failed: 'Failed',
  completed: 'Completed',
};

export const sessionTone: Record<SessionState, string> = {
  idle: tones.neutral,
  running: tones.active,
  waiting_human: tones.waiting,
  failed: tones.failed,
  completed: tones.success,
};

export const requirementTone: Record<RequirementStatus, string> = {
  todo: tones.neutral,
  doing: tones.active,
  waiting_confirmation: tones.waiting,
  done: tones.success,
  cancelled: tones.neutral,
};

export function StatusLabel({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded bg-current/8 px-1.5 py-0.5 text-[11px] leading-4 font-medium dark:bg-current/12 ${tone}`}>
      <span className="size-1.5 rounded-full bg-current" />{children}
    </span>
  );
}

export type BoardColumnSpec = {
  title: TranslationKey;
  icon: LucideIcon;
  tone: string;
};

export function BoardColumn({ id, column, hint, count, empty, children }: {
  id: string;
  column: BoardColumnSpec;
  hint?: TranslationKey;
  count: number;
  empty: TranslationKey;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const Icon = column.icon;
  return (
    <section className="board-column" aria-labelledby={id}>
      <header className="flex min-h-8 items-center gap-2 px-2">
        <Icon className={`size-4 shrink-0 ${column.tone}`} aria-hidden="true" />
        <h2 id={id} title={hint && t(hint)} className="text-sm font-semibold">{t(column.title)}</h2>
        <span className="min-w-5 rounded-md border bg-card px-1 text-center text-[11px] leading-[18px] font-medium text-muted-foreground tabular-nums">
          {count}
        </span>
      </header>
      {count > 0 ? children : (
        <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">{t(empty)}</p>
      )}
    </section>
  );
}

export function BoardMetric({ label, value, icon: Icon, tone = tones.neutral }: {
  label: TranslationKey;
  value: number;
  icon: LucideIcon;
  tone?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1 px-3 first:pl-0 last:pr-0 sm:min-w-28 sm:px-6">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className={`size-4 shrink-0 ${value ? tone : tones.neutral}`} aria-hidden="true" />
        {t(label)}
      </dt>
      <dd className="text-2xl leading-7 font-semibold tracking-tight tabular-nums">{value}</dd>
    </div>
  );
}
