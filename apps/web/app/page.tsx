'use client';

import Image from 'next/image';
import { lazy, memo, type RefObject, Suspense, type SyntheticEvent, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { version } from '@/package.json';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  BellOff,
  BellRing,
  Bot,
  ChartNoAxesColumn,
  Check,
  CircleDot,
  Clock3,
  Download,
  Ellipsis,
  FileText,
  FolderGit2,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Inbox,
  LayoutDashboard,
  Languages,
  LoaderCircle,
  MessagesSquare,
  MessageSquareReply,
  Moon,
  Network,
  Paperclip,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  TriangleAlert,
  UserRound,
  WifiOff,
  X,
} from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { NativeAuthSettings } from '@/components/native-auth-settings';
import { WorkspaceEnvironmentVariables, workspaceEnvironmentVariables } from '@/components/workspace-environment-variables';
import { AgentTraceTimeline } from '@/components/agent-trace-timeline';
import { ThinkingLoader } from '@/components/ui/thinking-loader';
import {
  AgentManagerApiError,
  AgentManagerClient,
  DEFAULT_AGENT_MANAGER_URL,
  defaultManagerUrlForLocation,
  normalizeManagerUrl,
  type AgentConfiguration,
  type AgentManagerConfiguration,
  type AgentManagerConfigurationSnapshot,
  type AgentModelCatalogDto,
  type NativeApiProfileDto,
  type AgentProvider,
  type AgentReasoningEffort,
  type AgentRunDto,
  type AgentTraceEventDto,
  type ManagerEventDto,
  type MessageAttachmentDto,
  type PullRequestDto,
  type PullRequestStatus,
  type RequirementActionAcceptedDto,
  type RequirementAgentConfigurationUpdate,
  type RequirementDto,
  type RequirementMessageDto,
  type RequirementStatus,
  type ReviewRequestDto,
  type AgentTimerDto,
  type SearchResultDto,
  type SandboxDto,
  type SessionState,
  type WorkspaceDto,
} from '@/lib/agent-manager-client';
import {
  ConversationRefreshCursor,
  countAppendedMessages,
  isAwayFromConversationBottom,
  isAwayFromConversationTop,
  mergeConversationSnapshot,
  mergeSelectedConversationMessage,
  requirementDetailModeForView,
  shouldAutoScrollTrace,
  shouldResetConversationOnOpen,
  type RequirementDetailMode,
  type RequirementDetailSourceView,
} from '@/lib/conversation-scroll';
import {
  applyRequirementScopedUpdate,
  collectRequirementAgentTrace,
  managerEventInvalidatesSearch,
  mergeAgentTrace,
  mergeVersionedSnapshot,
  mergeRefreshTargets,
  refreshTargetsForManagerEvent,
  replacePullRequestReviews,
  replaceRequirementPullRequests,
  replaceRequirementRuns,
  replaceRequirementTimers,
  upsertAgentTimer,
  upsertPullRequest,
  upsertRequirement,
  upsertReviewRequest,
  upsertRun,
  type DashboardRefreshTarget,
} from '@/lib/dashboard-state';
import { formatDuration } from '@/lib/format-duration';
import { summarizeRequirementRelations } from '@/lib/requirement-tree';
import { summarizeWorkspaceRequirements } from '@/lib/workspace-board';
import { useRequirementDraft, type DraftAttachment } from '@/lib/use-requirement-draft';
import {
  useDesktopNotifications,
  type DesktopNotificationAvailability,
} from '@/lib/use-desktop-notifications';
import { I18nProvider, useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import type { TranslationKey } from '@/locales/zh-CN';
import { PhoneRequirements } from '@/components/phone-requirements';
import { PhoneQuickReplies } from '@/components/phone-quick-replies';
import { usePhoneInbox, usePhoneReading } from '@/hooks/use-phone-inbox';
import { groupInbox, loadPhoneConversation, type PhoneInbox } from '@/lib/phone-inbox';
import { bindPhoneViewport, usePhoneLayout } from '@/hooks/use-phone-layout';
import { timeRangeOptions, usePhoneNavigation, type DashboardView, type TimeRange } from '@/hooks/use-phone-navigation';
import { PhonePreviews } from '@/lib/phone-previews';
import { RequirementTreeView } from '@/components/requirement-tree-view';

type ConnectionState = 'connecting' | 'online' | 'reconnecting' | 'offline';

// Phone refreshes can still deliver messages while an unrelated resource is unavailable.
// A null result preserves the last successful data for that resource.
function refreshBatch(phone: boolean) {
  return {
    warning: null as TranslationKey | null,
    async secondary<T>(request: Promise<T>, warning: TranslationKey = 'Some data could not be refreshed') {
      try {
        return await request;
      } catch (error) {
        if (!phone) throw error;
        this.warning ??= warning;
        return null;
      }
    },
  };
}

const UsageDashboard = lazy(() => import('@/components/usage-dashboard'));

const timeRangeMilliseconds: Record<Exclude<TimeRange, 'all'>, number> = {
  '1d': 24 * 60 * 60 * 1_000,
  '7d': 7 * 24 * 60 * 60 * 1_000,
  '30d': 30 * 24 * 60 * 60 * 1_000,
  '90d': 90 * 24 * 60 * 60 * 1_000,
};
const filterClockIntervalMilliseconds = 60_000;

const requirementColumns: Array<{
  status: RequirementStatus;
  title: TranslationKey;
  tone: string;
}> = [
  { status: 'todo', title: 'To do', tone: 'bg-sky-500' },
  { status: 'doing', title: 'In progress', tone: 'bg-amber-500' },
  { status: 'waiting_confirmation', title: 'To confirm', tone: 'bg-violet-500' },
  { status: 'done', title: 'Done', tone: 'bg-emerald-600' },
];

const pullRequestColumns: Array<{ status: PullRequestStatus; title: TranslationKey; tone: string }> = [
  { status: 'draft', title: 'DRAFT', tone: 'bg-slate-400' },
  { status: 'open', title: 'OPEN', tone: 'bg-emerald-500' },
  { status: 'closed', title: 'CLOSED', tone: 'bg-rose-500' },
  { status: 'merged', title: 'MERGED', tone: 'bg-violet-500' },
];

const sessionColumns: Array<{
  state: SessionState;
  title: TranslationKey;
  tone: string;
}> = [
  { state: 'idle', title: 'IDLE', tone: 'bg-slate-400' },
  { state: 'running', title: 'RUNNING', tone: 'bg-emerald-500' },
  { state: 'waiting_human', title: 'WAITING FOR HUMAN', tone: 'bg-violet-500' },
  { state: 'failed', title: 'FAILED', tone: 'bg-rose-500' },
  { state: 'completed', title: 'COMPLETED', tone: 'bg-teal-600' },
];

const agentTimerColumns: Array<{
  status: AgentTimerDto['status'];
  title: TranslationKey;
  tone: string;
}> = [
  { status: 'active', title: 'ACTIVE', tone: 'bg-emerald-500' },
  { status: 'completed', title: 'COMPLETED', tone: 'bg-violet-500' },
  { status: 'cancelled', title: 'CANCELLED', tone: 'bg-slate-400' },
];

const workspaceColumns: Array<{
  state: 'running' | 'idle';
  title: TranslationKey;
  tone: string;
}> = [
  { state: 'idle', title: 'Idle workspaces', tone: 'bg-slate-400' },
  { state: 'running', title: 'Running workspaces', tone: 'bg-emerald-500' },
];

const stateLabel: Record<SessionState, TranslationKey> = {
  idle: 'Idle',
  running: 'Running',
  waiting_human: 'Waiting for human',
  failed: 'Failed',
  completed: 'Completed',
};

const stateDot: Record<SessionState, string> = {
  idle: 'bg-slate-400',
  running: 'bg-emerald-500',
  waiting_human: 'bg-violet-500',
  failed: 'bg-rose-500',
  completed: 'bg-teal-600',
};

const statusLabel: Record<RequirementStatus, TranslationKey> = {
  todo: 'TODO',
  doing: 'DOING',
  waiting_confirmation: 'Awaiting confirmation',
  done: 'DONE',
  cancelled: 'Cancelled',
};

const authorLabel: Record<RequirementMessageDto['author'], TranslationKey> = {
  human: 'Human',
  rd_agent: 'RD Agent',
  reviewer: 'Reviewer',
  jev: 'Jev',
  system: 'System',
};

const searchKindLabel: Record<SearchResultDto['kind'], TranslationKey> = {
  requirement: 'Requirement match',
  message: 'Conversation match',
  pull_request: 'Pull Request match',
};

function providerLabel(provider: AgentProvider): string {
  return provider === 'codex' ? 'Codex' : provider === 'claude-code' ? 'Claude Code' : 'Native Agent';
}

function AgentModelSelect({ catalog, provider, value, onChange, id, name, disabled, size, ariaLabel }: {
  catalog: AgentModelCatalogDto | null;
  provider: AgentProvider;
  value: string;
  onChange: (value: string) => void;
  id?: string;
  name?: string;
  disabled?: boolean;
  size?: 'sm' | 'default';
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const models = catalog?.providers.find((entry) => entry.provider === provider)?.models ?? [];
  const selectedMissing = value && !models.some((model) => model.id === value);
  return (
    <NativeSelect
      id={id}
      name={name}
      value={value}
      disabled={disabled}
      size={size}
      onChange={(event) => onChange(event.target.value)}
      className="w-full"
      aria-label={ariaLabel}
    >
      <NativeSelectOption value="">{t('Use CLI default model')}</NativeSelectOption>
      {selectedMissing ? <NativeSelectOption value={value}>{value}</NativeSelectOption> : null}
      {models.map((model) => (
        <NativeSelectOption key={model.id} value={model.id} title={model.description ?? model.id}>
          {model.displayName === model.id ? model.id : `${model.displayName} · ${model.id}`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function NativeProfileSelect({ client, active, value, onChange, id, disabled, required = true, emptyLabel }: {
  client: AgentManagerClient;
  active: boolean;
  value: string;
  onChange: (value: string) => void;
  id: string;
  disabled?: boolean;
  required?: boolean;
  emptyLabel?: TranslationKey;
}) {
  const { t } = useI18n();
  const [items, setItems] = useState<NativeApiProfileDto[]>([]);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    void client.getNativeAuth().then((result) => { if (mounted) { setItems(result.items); setError(false); setLoaded(true); } })
      .catch(() => { if (mounted) { setError(true); setLoaded(true); } });
    return () => { mounted = false; };
  }, [active, client]);
  return <>
    <NativeSelect id={id} name="model" className="w-full" value={value} disabled={disabled} required={required}
      onChange={(event) => onChange(event.target.value)}>
      <NativeSelectOption value="">{emptyLabel ? t(emptyLabel) : t('Select a saved API profile')}</NativeSelectOption>
      {value && !items.some((item) => `profile:${item.id}` === value) ? <NativeSelectOption value={value}>{t('Saved profile unavailable')}</NativeSelectOption> : null}
      {items.map((item) => <NativeSelectOption key={item.id} value={`profile:${item.id}`}>
        {item.modelName} · {t(item.format === 'openai' ? 'OpenAI format' : 'Anthropic format')} · {item.baseUrl}
      </NativeSelectOption>)}
    </NativeSelect>
    {error ? <p className="mt-1 text-xs text-destructive">{t('Failed to load API profiles')}</p> : null}
    {loaded && !error && items.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{t('Add an API profile in Agent Manager runtime settings first.')}</p> : null}
  </>;
}

function agentConfigurationLabel(configuration: {
  provider: AgentProvider;
  model: string | null;
  reasoningEffort: AgentReasoningEffort | null;
}): string {
  const model = configuration.model?.startsWith('profile:') ? 'API profile' : configuration.model;
  return [providerLabel(configuration.provider), model, configuration.reasoningEffort].filter(Boolean).join(' · ');
}

function shortId(id: string): string {
  const value = id.replace(/^(req|ses|run|msg|tmr)_/, '');
  return value.length > 12 ? value.slice(0, 8) : value;
}

function formatAge(value: string, t: ReturnType<typeof useI18n>['t']): string {
  const milliseconds = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return t('just now');
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 1) return t('just now');
  if (minutes < 60) return t('{count}m', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('{count}h', { count: hours });
  return t('{count}d', { count: Math.floor(hours / 24) });
}

function formatTime(value: string, locale: 'en' | 'zh-CN'): string {
  return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function isWithinTimeRange(value: string, timeRange: TimeRange, now: number): boolean {
  if (timeRange === 'all') return true;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) && timestamp >= now - timeRangeMilliseconds[timeRange];
}

const MarkdownBody = memo(function MarkdownBody({ body, inverted = false }: { body: string; inverted?: boolean }) {
  return (
    <div className={`message-markdown ${inverted ? 'message-markdown-inverted' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
});

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function MessageAttachments({ attachments, apiUrl }: { attachments: MessageAttachmentDto[]; apiUrl: string }) {
  const { t } = useI18n();
  if (attachments.length === 0) return null;
  const client = new AgentManagerClient(apiUrl);
  const images = attachments.filter((attachment) => attachment.kind === 'image');
  const files = attachments.filter((attachment) => attachment.kind !== 'image');
  return (
    <div className="space-y-2">
      {images.length > 0 ? (
        <div className={`grid gap-2 ${images.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {images.map((attachment) => {
            const url = client.attachmentUrl(attachment.id);
            return (
              <div key={attachment.id} className="min-w-0 space-y-1">
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="group relative block min-w-0 overflow-hidden rounded-xl border border-black/8 bg-black/4 dark:border-white/10 dark:bg-white/5"
                  title={t('Open {name}', { name: attachment.fileName })}
                >
                  {/* oxlint-disable-next-line next/no-img-element -- Attachment URLs are dynamic local API resources. */}
                  <img
                    src={url}
                    alt={attachment.fileName}
                    loading="lazy"
                    className="max-h-72 min-h-24 w-full object-cover transition duration-200 group-hover:scale-[1.015]"
                  />
                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-2 py-1 text-[9px] text-white opacity-0 backdrop-blur-sm transition group-hover:opacity-100">
                    {attachment.fileName}
                  </span>
                </a>
                <a href={client.attachmentUrl(attachment.id, true)} download={attachment.fileName}
                  className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  aria-label={t('Download {name}', { name: attachment.fileName })}>
                  <Download className="size-3 shrink-0" />
                  <span className="truncate">{t('Download {name}', { name: attachment.fileName })}</span>
                </a>
              </div>
            );
          })}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="space-y-1.5">
          {files.map((attachment) => (
            <a
              key={attachment.id}
              href={client.attachmentUrl(attachment.id, true)}
              download={attachment.fileName}
              aria-label={t('Download {name}', { name: attachment.fileName })}
              rel="noreferrer"
              className="flex min-w-0 items-center gap-2.5 rounded-xl border border-black/8 bg-black/4 px-3 py-2.5 transition hover:bg-black/7 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/8"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-background/70 text-foreground"><FileText className="size-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-medium">{attachment.fileName}</span>
                <span className="mt-0.5 block text-[9px] opacity-65">{formatBytes(attachment.byteSize)} · {attachment.mediaType}</span>
              </span>
              <Download className="size-4 shrink-0" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const previewableImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const maxAttachmentBytes = 20 * 1024 * 1024;
const maxAttachmentsPerMessage = 6;

function DeleteRequirementDialog({
  requirement,
  busy,
  onDelete,
}: {
  requirement: RequirementDto;
  busy: boolean;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="xs" variant="destructive" disabled={busy} />}>
        <Trash2 data-icon="inline-start" />{t('Delete')}
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('Delete requirement?')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('Delete “{title}”? This only works before execution and cannot be undone.', { title: requirement.title })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
          >
            <Trash2 data-icon="inline-start" />{t('Delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EditRequirementDetailsDialog({ requirement, busy, onUpdate }: {
  requirement: RequirementDto;
  busy: boolean;
  onUpdate: (input: { title: string; description: string }) => Promise<void>;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [title, setTitle] = useState(requirement.title);
  const [description, setDescription] = useState(requirement.description);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onUpdate({ title: title.trim(), description: description.trim() });
      setOpen(false);
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : t('Failed to update requirement'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      setOpen(nextOpen);
      if (nextOpen) {
        setTitle(requirement.title);
        setDescription(requirement.description);
        setSubmitError(null);
      }
    }}>
      <DialogTrigger render={<Button type="button" variant="outline" size="xs" disabled={busy} />}>
        <FileText data-icon="inline-start" />{t('Edit requirement')}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-hidden p-0 sm:max-w-lg">
        <form className="flex max-h-[calc(100dvh-2rem)] min-h-0 flex-col" onSubmit={submit}>
          <DialogHeader className="shrink-0 px-4 pt-4 pr-12">
            <DialogTitle>{t('Edit requirement')}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto px-4">
            {submitError ? (
              <Alert variant="destructive" className="mt-5">
                <TriangleAlert />
                <AlertTitle>{t('Failed to update requirement')}</AlertTitle>
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            ) : null}
            <FieldGroup className="my-5 gap-4">
              <Field>
                <FieldLabel htmlFor={`${fieldId}-title`}>{t('Requirement title')}</FieldLabel>
                <Input id={`${fieldId}-title`} value={title} required disabled={submitting}
                  onChange={(event) => setTitle(event.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-description`}>{t('Task and acceptance criteria')}</FieldLabel>
                <Textarea id={`${fieldId}-description`} value={description} required disabled={submitting}
                  className="max-h-56 overflow-y-auto" onChange={(event) => setDescription(event.target.value)} />
              </Field>
            </FieldGroup>
          </div>
          <DialogFooter className="shrink-0 px-4 pb-4">
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={submitting || !title.trim() || !description.trim()}>
              {submitting ? <LoaderCircle className="animate-spin" /> : null}{t('Save changes')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditRequirementAgentConfigurationDialog({
  client,
  requirement,
  busy,
  modelCatalog,
  sandboxes,
  onUpdate,
}: {
  client: AgentManagerClient;
  requirement: RequirementDto;
  busy: boolean;
  modelCatalog: AgentModelCatalogDto | null;
  sandboxes: SandboxDto[];
  onUpdate: (input: RequirementAgentConfigurationUpdate) => Promise<void>;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [provider, setProvider] = useState<AgentProvider>(requirement.provider);
  const [model, setModel] = useState(requirement.model ?? '');
  const [reasoningEffort, setReasoningEffort] = useState(requirement.reasoningEffort ?? '');
  const [sandboxId, setSandboxId] = useState(requirement.sandboxId ?? '');
  const movesFromE2B = requirement.status === 'waiting_confirmation'
    && requirement.provider === 'native-agent' && provider !== 'native-agent'
    && sandboxes.some((sandbox) => sandbox.id === requirement.sandboxId && sandbox.kind === 'e2b');

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onUpdate({
        provider,
        model: model.trim() || null,
        reasoningEffort: reasoningEffort
          ? reasoningEffort as AgentReasoningEffort
          : null,
        ...(requirement.status === 'todo' ? { sandboxId: sandboxId || null } : {}),
      });
      setOpen(false);
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : t('Failed to update Agent configuration'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          setProvider(requirement.provider);
          setModel(requirement.model ?? '');
          setReasoningEffort(requirement.reasoningEffort ?? '');
          setSandboxId(requirement.sandboxId ?? '');
          setSubmitError(null);
        }
      }}
    >
      <DialogTrigger render={<Button type="button" variant="outline" size="xs" disabled={busy} />}>
        <SlidersHorizontal data-icon="inline-start" />{t('Edit Agent configuration')}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t('Edit Agent configuration')}</DialogTitle>
            {requirement.status !== 'todo' ? (
              <DialogDescription>
                {t('Changes take effect on the next Run. Switching Agent starts a new provider conversation with the previous requirement messages; the previous provider context cannot be resumed.')}
                {movesFromE2B ? ` ${t('Headless Agents use the Default workspace when switching from an E2B workspace.')}` : null}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          {submitError ? (
            <Alert variant="destructive" className="mt-5">
              <TriangleAlert />
              <AlertTitle>{t('Failed to update Agent configuration')}</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="my-5 gap-4">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-provider`}>{t('RD Agent')}</FieldLabel>
              <NativeSelect
                id={`${fieldId}-provider`}
                name="provider"
                className="w-full"
                value={provider}
                disabled={submitting}
                onChange={(event) => {
                  setProvider(event.target.value as AgentProvider);
                  setModel('');
                  setReasoningEffort('');
                  if (event.target.value !== 'native-agent' &&
                    sandboxes.find((sandbox) => sandbox.id === sandboxId)?.kind === 'e2b') setSandboxId('');
                }}
              >
                <NativeSelectOption value="codex">Codex headless</NativeSelectOption>
                <NativeSelectOption value="claude-code">Claude Code headless</NativeSelectOption>
                <NativeSelectOption value="native-agent">Native Agent</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-model`}>{t(provider === 'native-agent' ? 'API profile' : 'Model')}</FieldLabel>
              {provider === 'native-agent' ? <NativeProfileSelect client={client} active={open} id={`${fieldId}-model`}
                value={model} onChange={setModel} disabled={submitting} /> : <AgentModelSelect
                id={`${fieldId}-model`}
                name="model"
                catalog={modelCatalog}
                provider={provider}
                value={model}
                onChange={setModel}
                disabled={submitting}
              />}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-reasoning-effort`}>{t('Reasoning effort')}</FieldLabel>
              <NativeSelect
                id={`${fieldId}-reasoning-effort`}
                name="reasoningEffort"
                className="w-full"
                value={reasoningEffort}
                disabled={submitting}
                onChange={(event) => setReasoningEffort(event.target.value as AgentReasoningEffort | '')}
              >
                <NativeSelectOption value="">{t('Default reasoning')}</NativeSelectOption>
                <NativeSelectOption value="low">Low</NativeSelectOption>
                <NativeSelectOption value="medium">Medium</NativeSelectOption>
                <NativeSelectOption value="high">High</NativeSelectOption>
                <NativeSelectOption value="xhigh">XHigh</NativeSelectOption>
                <NativeSelectOption value="max">Max</NativeSelectOption>
              </NativeSelect>
            </Field>
            {requirement.status === 'todo' ? (
              <Field>
                <FieldLabel htmlFor={`${fieldId}-sandbox`}>{t('Workspace')}</FieldLabel>
                <NativeSelect id={`${fieldId}-sandbox`} name="sandboxId" className="w-full"
                  value={sandboxId} disabled={submitting} onChange={(event) => setSandboxId(event.target.value)}>
                  {sandboxes.filter((sandbox) => sandbox.id === 'local' || sandbox.kind === 'local' || provider === 'native-agent')
                    .map((sandbox) => <NativeSelectOption key={sandbox.id} value={sandbox.id === 'local' ? '' : sandbox.id}>
                      {sandbox.id === 'local' ? t('Default workspace') : sandbox.name} · {sandbox.cwd ?? t('Sandbox default directory')}
                    </NativeSelectOption>)}
                </NativeSelect>
              </Field>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={submitting}>
              {submitting ? <LoaderCircle className="animate-spin" /> : null}{t('Save changes')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RequirementCard({
  requirement,
  searchMatch,
  busy,
  onOpen,
  onStart,
  onDelete,
  onConfirm,
}: {
  requirement: RequirementDto;
  searchMatch?: SearchResultDto;
  busy: boolean;
  onOpen: () => void;
  onStart: () => void;
  onDelete: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <article className="rounded-xl border border-border/80 bg-card p-3.5 shadow-[0_1px_2px_oklch(0.18_0.02_255/0.05)] transition hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-[0_8px_24px_oklch(0.18_0.02_255/0.08)]">
      <div className="flex items-start justify-between gap-3">
        <Badge variant="outline" className="h-5 rounded-md bg-muted/45 px-1.5 font-mono text-[10px] text-muted-foreground">
          REQ-{shortId(requirement.id)}
        </Badge>
        <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <Clock3 className="size-3" />{formatAge(requirement.updatedAt, t)}
        </span>
      </div>

      <button type="button" className="mt-2.5 block w-full min-w-0 overflow-hidden text-left" onClick={onOpen}>
        <h3 className="line-clamp-2 text-[13px] leading-5 font-semibold tracking-[-0.01em] [overflow-wrap:anywhere] hover:underline">{requirement.title}</h3>
        <p className="mt-1 line-clamp-2 text-[10px] leading-4 text-muted-foreground [overflow-wrap:anywhere]">{requirement.description}</p>
      </button>

      {searchMatch ? (
        <button type="button" className="mt-3 block w-full rounded-lg bg-sky-500/7 px-2.5 py-2 text-left" onClick={onOpen}>
          <span className="flex items-center gap-1.5 text-[9px] font-semibold text-sky-700 dark:text-sky-300">
            <Search className="size-3" />{t(searchKindLabel[searchMatch.kind])}
          </span>
          <span className="mt-1 line-clamp-2 block text-[10px] leading-4 text-foreground/75 [overflow-wrap:anywhere]">{searchMatch.excerpt || searchMatch.title}</span>
        </button>
      ) : null}

      {requirement.session.lastError ? (
        <div className="mt-3 flex items-start gap-2 rounded-lg bg-rose-500/8 px-2.5 py-2 text-[10px] leading-4 text-rose-700 dark:text-rose-300">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" />{requirement.session.lastError}
        </div>
      ) : null}

      <div className="mt-3 border-t border-border/70 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className={`size-2 shrink-0 rounded-full ${stateDot[requirement.session.state]}`} />
            <span className="text-[10px] font-medium">RD · {t(stateLabel[requirement.session.state])}</span>
          </div>
          <span className="max-w-32 shrink-0 truncate font-mono text-[9px] text-muted-foreground" title={agentConfigurationLabel(requirement)}>{agentConfigurationLabel(requirement)}</span>
        </div>
        <p className="mt-1.5 truncate font-mono text-[9px] text-muted-foreground">ses-{shortId(requirement.session.id)}</p>
      </div>

      {requirement.status === 'todo' ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button size="xs" disabled={busy} onClick={onStart}>
            {busy ? <LoaderCircle className="animate-spin" /> : <Play data-icon="inline-start" />}{t('Start')}
          </Button>
          <DeleteRequirementDialog requirement={requirement} busy={busy} onDelete={onDelete} />
        </div>
      ) : null}
      {requirement.status === 'waiting_confirmation' ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button size="xs" variant="outline" disabled={busy} onClick={onOpen}><MessageSquareReply data-icon="inline-start" />{t('Reply')}</Button>
          <Button size="xs" disabled={busy} onClick={onConfirm}><Check data-icon="inline-start" />{t('Complete')}</Button>
        </div>
      ) : null}
      {requirement.status === 'doing' && requirement.session.state !== 'running' ? (
        <Button size="xs" variant="outline" className="mt-3 w-full" onClick={onOpen}><MessageSquareReply data-icon="inline-start" />{t('Open conversation')}</Button>
      ) : null}
      {requirement.status === 'done' ? (
        <Button size="xs" variant="outline" className="mt-3 w-full" onClick={onOpen}><MessageSquareReply data-icon="inline-start" />{t('Reply')}</Button>
      ) : null}
    </article>
  );
}

function SessionCard({ requirement, busy, onOpen, onRetry }: {
  requirement: RequirementDto;
  busy: boolean;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <article className="rounded-xl border border-border/80 bg-card p-3.5">
      <button type="button" className="block w-full text-left" onClick={onOpen}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className={`size-2 rounded-full ${stateDot[requirement.session.state]}`} />
            <span className="font-mono text-[10px] font-semibold">REQ-{shortId(requirement.id)}</span>
          </div>
          <Badge variant="secondary" className="h-5 max-w-40 truncate font-mono text-[9px]" title={agentConfigurationLabel(requirement)}>{agentConfigurationLabel(requirement)}</Badge>
        </div>
        <h3 className="mt-2.5 truncate text-xs font-semibold hover:underline">{requirement.title}</h3>
        <p className="mt-1.5 truncate font-mono text-[9px] text-muted-foreground">ses-{shortId(requirement.session.id)}</p>
      </button>
      {requirement.session.lastError ? (
        <Button size="xs" variant="destructive" className="mt-3 w-full" disabled={busy} onClick={onRetry}>
          {busy ? <LoaderCircle className="animate-spin" /> : <RotateCcw data-icon="inline-start" />}{t('Retry original Session')}
        </Button>
      ) : null}
    </article>
  );
}

function ReviewAgentDialog({ client, requirement, activeReview, busy, modelCatalog, onReview }: {
  client: AgentManagerClient;
  requirement?: RequirementDto;
  activeReview?: ReviewRequestDto;
  busy: boolean;
  modelCatalog: AgentModelCatalogDto | null;
  onReview: (configuration: AgentConfiguration) => Promise<void>;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [provider, setProvider] = useState<AgentProvider>('codex');
  const [model, setModel] = useState('');
  const nativeOnly = requirement?.provider === 'native-agent';
  const reviewerProvider = nativeOnly ? 'native-agent' : provider;
  const disabled = busy || submitting || Boolean(activeReview);

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const reasoningEffort = form.get('reasoningEffort');
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onReview({
        provider: reviewerProvider,
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(typeof reasoningEffort === 'string' && reasoningEffort
          ? { reasoningEffort: reasoningEffort as AgentReasoningEffort }
          : {}),
      });
      formElement.reset();
      setProvider('codex');
      setModel('');
      setOpen(false);
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : t('Failed to request a review'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) setSubmitError(null);
      }}
    >
      <DialogTrigger render={<Button size="xs" disabled={disabled} />}>
        {disabled ? <LoaderCircle className="animate-spin" /> : <ScanSearch data-icon="inline-start" />}
        {activeReview ? t('Reviewing') : t('Request review')}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t('Request a PR review')}</DialogTitle>
          </DialogHeader>
          {submitError ? (
            <Alert variant="destructive" className="mt-5">
              <TriangleAlert />
              <AlertTitle>{t('Failed to request a review')}</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="my-5 gap-4">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-provider`}>{t('Reviewer Agent')}</FieldLabel>
              {nativeOnly ? <NativeSelect id={`${fieldId}-provider`} name="provider" className="w-full" value="native-agent" disabled>
                <NativeSelectOption value="native-agent">{t('Native Agent Reviewer')}</NativeSelectOption>
              </NativeSelect> : <NativeSelect
                id={`${fieldId}-provider`}
                name="provider"
                className="w-full"
                value={provider}
                onChange={(event) => {
                  setProvider(event.target.value as AgentProvider);
                  setModel('');
                }}
              >
                <NativeSelectOption value="codex">{t('Codex Reviewer')}</NativeSelectOption>
                <NativeSelectOption value="claude-code">{t('Claude Reviewer')}</NativeSelectOption>
              </NativeSelect>}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-model`}>{t(nativeOnly ? 'API profile' : 'Model')}</FieldLabel>
              {nativeOnly ? <NativeProfileSelect client={client} active={open} id={`${fieldId}-model`}
                value={model} onChange={setModel} disabled={submitting} required={false}
                emptyLabel="Use Requirement API profile" /> : <AgentModelSelect
                id={`${fieldId}-model`}
                name="model"
                catalog={modelCatalog}
                provider={provider}
                value={model}
                onChange={setModel}
              />}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-reasoning-effort`}>{t('Reasoning effort')}</FieldLabel>
              <NativeSelect id={`${fieldId}-reasoning-effort`} name="reasoningEffort" className="w-full" defaultValue="">
                <NativeSelectOption value="">{t(nativeOnly ? 'Use Requirement reasoning effort' : 'Default reasoning')}</NativeSelectOption>
                <NativeSelectOption value="low">Low</NativeSelectOption>
                <NativeSelectOption value="medium">Medium</NativeSelectOption>
                <NativeSelectOption value="high">High</NativeSelectOption>
                <NativeSelectOption value="xhigh">XHigh</NativeSelectOption>
                <NativeSelectOption value="max">Max</NativeSelectOption>
              </NativeSelect>
            </Field>
          </FieldGroup>
          <p className="mb-5 text-xs text-muted-foreground">{t(nativeOnly
            ? 'The Native Reviewer uses this Requirement’s workspace. In E2B, its tools run remotely without a Codex or Claude CLI.'
            : 'The Reviewer uses this Requirement’s workspace.')}</p>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={submitting}>
              {submitting ? <LoaderCircle className="animate-spin" /> : <ScanSearch data-icon="inline-start" />}
              {t('Request review')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PullRequestCard({ client, pullRequest, requirement, activeReview, busy, modelCatalog, onReview }: {
  client: AgentManagerClient;
  pullRequest: PullRequestDto;
  requirement?: RequirementDto;
  activeReview?: ReviewRequestDto;
  busy: boolean;
  modelCatalog: AgentModelCatalogDto | null;
  onReview: (configuration: AgentConfiguration) => Promise<void>;
}) {
  return (
    <article className="rounded-xl border border-border/80 bg-card p-3.5 shadow-[0_1px_2px_oklch(0.18_0.02_255/0.05)]">
      <div className="flex items-center justify-between gap-3">
        <Badge variant="outline" className="h-5 font-mono text-[10px]">{pullRequest.repository}#{pullRequest.number}</Badge>
        <span className="font-mono text-[9px] text-muted-foreground">{pullRequest.headSha.slice(0, 8)}</span>
      </div>
      <a href={pullRequest.url} target="_blank" rel="noreferrer" className="mt-2.5 flex items-start gap-1.5 text-[13px] leading-5 font-semibold hover:underline">
        <span className="min-w-0 flex-1">{pullRequest.title}</span><ExternalLink className="mt-0.5 size-3 shrink-0" />
      </a>
      <p className="mt-1 text-[10px] text-muted-foreground">{pullRequest.headBranch} → {pullRequest.baseBranch}</p>
      {requirement ? (
        <p className="mt-2 truncate text-[10px] text-foreground/75">REQ-{shortId(requirement.id)} · {requirement.title}</p>
      ) : null}
      {pullRequest.status === 'open' ? (
        <div className="mt-3 border-t border-border/70 pt-3">
          <ReviewAgentDialog client={client} requirement={requirement} activeReview={activeReview} busy={busy} modelCatalog={modelCatalog} onReview={onReview} />
        </div>
      ) : null}
    </article>
  );
}

function AgentTimerDetails({ timer, requirement, showRequirement = false }: {
  timer: AgentTimerDto;
  requirement?: RequirementDto;
  showRequirement?: boolean;
}) {
  const { locale, t } = useI18n();
  const status = agentTimerColumns.find((column) => column.status === timer.status);
  const eventLabel = timer.status === 'active'
    ? t('Next wake-up')
    : timer.status === 'completed' ? t('Last wake-up') : t('Stopped');
  const eventTime = timer.status === 'active'
    ? timer.nextFireAt
    : timer.status === 'completed' ? timer.lastFiredAt : timer.updatedAt;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary/8 text-primary"><Clock3 className="size-3.5" /></span>
          {t('Timer details')}
        </DialogTitle>
        <DialogDescription className="flex items-center gap-2 font-mono text-[10px]">
          TIMER-{shortId(timer.id)}
          <span aria-hidden="true">·</span>
          <span className="flex items-center gap-1.5 font-sans font-medium">
            <span className={`size-1.5 rounded-full ${status?.tone ?? 'bg-slate-400'}`} />
            {status ? t(status.title) : timer.status.toUpperCase()}
          </span>
        </DialogDescription>
      </DialogHeader>

      <div className="min-w-0 space-y-4">
        <section className="min-w-0">
          <h3 className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Timer description')}</h3>
          <p className="mt-1.5 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl border border-border/70 bg-muted/30 px-3 py-2.5 text-xs leading-5">
            {timer.description}
          </p>
        </section>

        <dl className="grid grid-cols-2 gap-2 text-[10px]">
          <div className="rounded-lg bg-muted/30 px-3 py-2.5">
            <dt className="text-[9px] text-muted-foreground">{t('Pattern')}</dt>
            <dd className="mt-0.5 font-medium">{timer.schedule === 'once' ? t('One time') : t('Recurring')}</dd>
          </div>
          <div className="rounded-lg bg-muted/30 px-3 py-2.5">
            <dt className="text-[9px] text-muted-foreground">{t('Interval')}</dt>
            <dd className="mt-0.5 font-medium">{formatDuration(timer.intervalSeconds, t)}</dd>
          </div>
          <div className="col-span-2 rounded-lg bg-muted/30 px-3 py-2.5">
            <dt className="text-[9px] text-muted-foreground">{eventLabel}</dt>
            <dd className="mt-0.5 font-medium">{eventTime ? formatTime(eventTime, locale) : '—'}</dd>
          </div>
        </dl>

        {showRequirement ? (
          <section>
            <h3 className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Linked requirement')}</h3>
            <div className="mt-1.5 rounded-xl border border-border/70 px-3 py-2.5">
              <p className="truncate text-xs font-medium">{requirement?.title ?? t('Requirement unavailable')}</p>
              <p className="mt-1 font-mono text-[9px] text-muted-foreground">REQ-{shortId(timer.requirementId)}</p>
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}

function AgentTimerCard({ timer, requirement, onOpenRequirement }: {
  timer: AgentTimerDto;
  requirement?: RequirementDto;
  onOpenRequirement: () => void;
}) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const status = agentTimerColumns.find((column) => column.status === timer.status);
  const eventLabel = timer.status === 'active'
    ? t('Next wake-up')
    : timer.status === 'completed' ? t('Last wake-up') : t('Stopped');
  const eventTime = timer.status === 'active'
    ? timer.nextFireAt
    : timer.status === 'completed' ? timer.lastFiredAt : timer.updatedAt;
  const scheduleLabel = timer.schedule === 'once'
    ? t('Once after {duration}', { duration: formatDuration(timer.intervalSeconds, t) })
    : t('Every {duration}', { duration: formatDuration(timer.intervalSeconds, t) });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <article className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-[0_1px_2px_oklch(0.18_0.02_255/0.05)]">
        <DialogTrigger
          render={<button type="button" aria-label={`${t('Timer details')}: ${timer.description}`} className="group block w-full p-3.5 text-left transition-colors hover:bg-muted/25" />}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`size-2 shrink-0 rounded-full ${status?.tone ?? 'bg-slate-400'}`} />
              <span className="truncate font-mono text-[10px] font-semibold">TIMER-{shortId(timer.id)}</span>
            </div>
            <span className="shrink-0 text-[9px] font-medium text-muted-foreground">
              {status ? t(status.title) : timer.status.toUpperCase()}
            </span>
          </div>

          <h3 className="mt-2.5 truncate text-xs font-semibold group-hover:underline">
            {timer.description}
          </h3>
          <p className="mt-1.5 truncate text-[10px] text-foreground/75">
            REQ-{shortId(timer.requirementId)} · {requirement?.title ?? t('Requirement unavailable')}
          </p>

          <div className="mt-2.5 flex items-center justify-between gap-3 text-[10px] text-muted-foreground">
            <span className="truncate">{scheduleLabel}</span>
            <span className="shrink-0">{eventLabel}: {eventTime ? formatTime(eventTime, locale) : '—'}</span>
          </div>
        </DialogTrigger>
      </article>

      <DialogContent className="min-w-0 overflow-x-hidden sm:max-w-lg">
        <AgentTimerDetails timer={timer} requirement={requirement} showRequirement />

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>{t('Close')}</DialogClose>
          <Button
            type="button"
            disabled={!requirement}
            onClick={() => {
              setOpen(false);
              onOpenRequirement();
            }}
          >
            <MessagesSquare data-icon="inline-start" />{t('Open requirement')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequirementPullRequestCard({ client, requirement, pullRequest, activeReview, busy, modelCatalog, onReview }: {
  client: AgentManagerClient;
  requirement: RequirementDto;
  pullRequest: PullRequestDto;
  activeReview?: ReviewRequestDto;
  busy: boolean;
  modelCatalog: AgentModelCatalogDto | null;
  onReview: (configuration: AgentConfiguration) => Promise<void>;
}) {
  const { t } = useI18n();
  const status = pullRequestColumns.find((column) => column.status === pullRequest.status);

  return (
    <article className="rounded-xl border border-border/80 bg-card px-4 py-3.5 shadow-[0_1px_2px_oklch(0.18_0.02_255/0.04)]">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="h-5 font-mono text-[10px]">{pullRequest.repository}#{pullRequest.number}</Badge>
            <span className="flex items-center gap-1.5 text-[9px] font-medium text-muted-foreground">
              <span className={`size-1.5 rounded-full ${status?.tone ?? 'bg-slate-400'}`} />
              {status ? t(status.title) : pullRequest.status.toUpperCase()}
            </span>
            <span className="font-mono text-[9px] text-muted-foreground">{pullRequest.headSha.slice(0, 8)}</span>
          </div>
          <a href={pullRequest.url} target="_blank" rel="noreferrer" className="mt-2 flex w-fit max-w-full items-start gap-1.5 text-[13px] leading-5 font-semibold hover:underline">
            <span className="min-w-0">{pullRequest.title}</span><ExternalLink className="mt-0.5 size-3 shrink-0" />
          </a>
          <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{pullRequest.headBranch} → {pullRequest.baseBranch}</span>
          </p>
        </div>

        {pullRequest.status === 'open' ? (
          <div className="w-full shrink-0 border-t border-border/70 pt-3 sm:w-auto sm:border-t-0 sm:pt-0">
            <ReviewAgentDialog client={client} requirement={requirement} activeReview={activeReview} busy={busy} modelCatalog={modelCatalog} onReview={onReview} />
          </div>
        ) : null}
      </div>
    </article>
  );
}

function NewRequirementDialog({ client, disabled, modelCatalog, sandboxes, onCreate }: {
  client: AgentManagerClient;
  disabled: boolean;
  modelCatalog: AgentModelCatalogDto | null;
  sandboxes: SandboxDto[];
  onCreate: (input: { title: string; description: string } & AgentConfiguration) => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const phone = usePhoneLayout();
  const [advanced, setAdvanced] = useState(false);
  const hideSettings = phone && !advanced;
  const [provider, setProvider] = useState<AgentProvider>('codex');
  const [model, setModel] = useState('');

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const title = form.get('title');
    const description = form.get('description');
    const reasoningEffort = form.get('reasoningEffort');
    const sandboxId = form.get('sandboxId');
    if (typeof title !== 'string' || typeof description !== 'string') return;
    setSubmitting(true);
    try {
      await onCreate({
        title: title.trim(),
        description: description.trim(),
        provider,
        ...(typeof sandboxId === 'string' && sandboxId ? { sandboxId } : {}),
        ...(model ? { model } : {}),
        ...(typeof reasoningEffort === 'string' && reasoningEffort
          ? { reasoningEffort: reasoningEffort as AgentReasoningEffort }
          : {}),
      });
      formElement.reset();
      setProvider('codex');
      setModel('');
      setAdvanced(false);
      setOpen(false);
    } catch {
      // The parent surfaces the API error while the dialog keeps the entered values.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" className="max-[390px]:size-8 max-[390px]:px-0" disabled={disabled} aria-label={t('New requirement')} title={t('New requirement')} />}>
        <Plus data-icon="inline-start" /><span className="max-[390px]:hidden">{t('New')}</span>
      </DialogTrigger>
      <DialogContent data-phone-form={phone || undefined} className="max-h-[calc(100dvh-2rem)] overflow-hidden p-0 sm:max-w-lg">
        <form className="flex max-h-[calc(100dvh-2rem)] min-h-0 flex-col" onSubmit={submit}>
          <DialogHeader className="shrink-0 px-4 pt-4 pr-12">
            <DialogTitle>{t('New requirement')}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto px-4">
            <FieldGroup className="my-5 gap-4">
              <Field>
                <FieldLabel htmlFor="requirement-title">{t('Requirement title')}</FieldLabel>
                <Input id="requirement-title" name="title" required placeholder={t('For example: improve bulk import throughput')} />
              </Field>
              <Field>
                <FieldLabel htmlFor="requirement-description">{t('Task and acceptance criteria')}</FieldLabel>
                <Textarea
                  id="requirement-description"
                  name="description"
                  className="max-h-56 overflow-y-auto"
                  required
                  placeholder={t('Feature work, validation, or performance goals')}
                />
              </Field>
              {phone && (
                <Button variant="outline" type="button" className="h-11" aria-expanded={advanced}
                  disabled={provider === 'native-agent' && !model} onClick={() => setAdvanced(!advanced)}>
                  <Settings2 />{t('Agent settings')} · {providerLabel(provider)}
                </Button>
              )}
              <Field className={hideSettings ? 'hidden' : undefined}>
                <FieldLabel htmlFor="requirement-provider">{t('RD Agent')}</FieldLabel>
                <NativeSelect
                  id="requirement-provider"
                  name="provider"
                  className="w-full"
                  value={provider}
                  onChange={(event) => {
                    setProvider(event.target.value as AgentProvider);
                    setModel('');
                  }}
                >
                  <NativeSelectOption value="codex">Codex headless</NativeSelectOption>
                  <NativeSelectOption value="claude-code">Claude Code headless</NativeSelectOption>
                  <NativeSelectOption value="native-agent">Native Agent</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field className={hideSettings ? 'hidden' : undefined}>
                <FieldLabel htmlFor="requirement-model">{t(provider === 'native-agent' ? 'API profile' : 'Model')}</FieldLabel>
                {provider === 'native-agent' ? <NativeProfileSelect client={client} active={open} id="requirement-model"
                  value={model} onChange={setModel} disabled={submitting} /> : <AgentModelSelect
                  id="requirement-model"
                  name="model"
                  catalog={modelCatalog}
                  provider={provider}
                  value={model}
                  onChange={setModel}
                />}
              </Field>
              <Field className={hideSettings ? 'hidden' : undefined}>
                <FieldLabel htmlFor="requirement-reasoning-effort">{t('Reasoning effort')}</FieldLabel>
                <NativeSelect id="requirement-reasoning-effort" name="reasoningEffort" className="w-full" defaultValue="">
                  <NativeSelectOption value="">{t('Default reasoning')}</NativeSelectOption>
                  <NativeSelectOption value="low">Low</NativeSelectOption>
                  <NativeSelectOption value="medium">Medium</NativeSelectOption>
                  <NativeSelectOption value="high">High</NativeSelectOption>
                  <NativeSelectOption value="xhigh">XHigh</NativeSelectOption>
                  <NativeSelectOption value="max">Max</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field className={hideSettings ? 'hidden' : undefined}>
                <FieldLabel htmlFor="requirement-sandbox">{t('Workspace')}</FieldLabel>
                <NativeSelect key={provider} id="requirement-sandbox" name="sandboxId" className="w-full" defaultValue="">
                  {sandboxes.filter((sandbox) => sandbox.id === 'local' || sandbox.kind === 'local' || provider === 'native-agent')
                    .map((sandbox) => <NativeSelectOption key={sandbox.id} value={sandbox.id === 'local' ? '' : sandbox.id}>
                      {sandbox.id === 'local' ? t('Default workspace') : sandbox.name} · {sandbox.cwd ?? t('Sandbox default directory')}
                    </NativeSelectOption>)}
                </NativeSelect>
              </Field>
            </FieldGroup>
          </div>
          <DialogFooter className="mx-0 mb-0 shrink-0">
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit" disabled={submitting}>{submitting ? <LoaderCircle className="animate-spin" /> : null}{t('Create')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConnectionDialog({ apiUrl, onConnect }: { apiUrl: string; onConnect: (url: string) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(apiUrl);
  const [error, setError] = useState<string | null>(null);

  function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    try {
      onConnect(normalizeManagerUrl(value));
      setError(null);
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Invalid URL'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) setValue(apiUrl); }}>
      <DialogTrigger render={<Button variant="outline" size="icon" aria-label={t('Agent Manager connection settings')} />}><Settings2 /></DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t('Connect to Agent Manager')}</DialogTitle>
            <DialogDescription>{t('The URL is stored in this browser and is not written to the project or uploaded.')}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="my-5">
            <Field>
              <FieldLabel htmlFor="manager-url">{t('HTTP URL')}</FieldLabel>
              <Input id="manager-url" value={value} onChange={(event) => setValue(event.target.value)} placeholder={DEFAULT_AGENT_MANAGER_URL} />
            </Field>
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button type="submit">{t('Connect')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ManagerConfigurationDialog({
  client,
  configuration,
  disabled,
  onModelsUpdated,
  notificationAvailability,
  notificationBusy,
  notificationsEnabled,
  onNotificationPreferenceChange,
  onRequestNotificationPermission,
  onSave,
  workspace,
}: {
  client: AgentManagerClient;
  configuration: AgentManagerConfigurationSnapshot | null;
  disabled: boolean;
  onModelsUpdated: (catalog: AgentModelCatalogDto) => void;
  notificationAvailability: DesktopNotificationAvailability;
  notificationBusy: boolean;
  notificationsEnabled: boolean;
  onNotificationPreferenceChange: (enabled: boolean) => Promise<void>;
  onRequestNotificationPermission: () => Promise<void>;
  onSave: (values: Partial<AgentManagerConfiguration>) => Promise<void>;
  workspace: WorkspaceDto | null;
}) {
  const { t } = useI18n();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<AgentManagerConfiguration | null>(configuration?.values ?? null);
  const [jevApiKey, setJevApiKey] = useState('');
  const [clearJevApiKey, setClearJevApiKey] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [modelRefreshResult, setModelRefreshResult] = useState<{ message: string; warning: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update<K extends keyof AgentManagerConfiguration>(field: K, value: AgentManagerConfiguration[K]) {
    setValues((current) => current ? { ...current, [field]: value } : current);
  }

  async function refreshModels() {
    if (refreshingModels || disabled) return;
    setRefreshingModels(true);
    setModelRefreshResult(null);
    try {
      const catalog = await client.refreshAgentModels();
      onModelsUpdated(catalog);
      const staleProviders = catalog.providers.filter((entry) => entry.stale).map((entry) => providerLabel(entry.provider));
      setModelRefreshResult({
        message: staleProviders.length > 0
          ? t('Could not update models for {providers}. Previously available models are still usable.', { providers: staleProviders.join(', ') })
          : t('Model list updated.'),
        warning: staleProviders.length > 0,
      });
    } catch (caught) {
      setModelRefreshResult({
        message: `${t('Failed to update model list')}${caught instanceof Error ? `: ${caught.message}` : ''}`,
        warning: true,
      });
    } finally {
      setRefreshingModels(false);
    }
  }

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    if (!values || !configuration) return;
    const patch = Object.fromEntries(
      (Object.keys(values) as Array<keyof AgentManagerConfiguration>)
        .filter((field) => values[field] !== configuration.values[field])
        .map((field) => [field, values[field]]),
    ) as Partial<AgentManagerConfiguration>;
    if (jevApiKey.trim()) patch.jevApiKey = jevApiKey.trim();
    else if (clearJevApiKey) patch.jevApiKey = null;
    setSubmitting(true);
    setError(null);
    try {
      if (Object.keys(patch).length > 0) await onSave(patch);
      setJevApiKey('');
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Failed to save configuration'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setValues(configuration?.values ?? null);
          setJevApiKey('');
          setClearJevApiKey(false);
          setModelRefreshResult(null);
          setError(null);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="icon" disabled={disabled} aria-label={t('Agent Manager configuration')} />}>
        <SlidersHorizontal />
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <div>
          {/* Keep the Manager and Native API profile forms independent. */}
          <form id={formId} onSubmit={submit} />
          <DialogHeader>
            <DialogTitle>{t('Agent Manager configuration')}</DialogTitle>
            <DialogDescription>{t('Native Agent credentials, reconciliation, requirement and attachment retention, commit attribution, Jev, and log level changes apply immediately. Other settings take effect after restart.')}</DialogDescription>
          </DialogHeader>
          {configuration?.restartRequired ? (
            <Alert className="mt-4">
              <TriangleAlert />
              <AlertTitle>{t('Restart required')}</AlertTitle>
              <AlertDescription>{t('One or more saved settings will apply the next time Agent Manager starts.')}</AlertDescription>
            </Alert>
          ) : null}
          {values ? (
            <FieldGroup className="my-5 gap-5">
              <div>
                <p className="mb-3 text-xs font-semibold">{t('Browser settings')}</p>
                <div className="rounded-lg border border-border p-3">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-medium">{t('Browser notifications')}</p>
                      <p className="mt-1 text-[10px] text-muted-foreground">{t('Enabled by default and stored only in this browser. Changes apply immediately.')}</p>
                    </div>
                    <Switch
                      aria-label={t('Browser notifications')}
                      checked={notificationsEnabled}
                      disabled={notificationAvailability === 'checking' || notificationBusy}
                      onCheckedChange={(checked) => void onNotificationPreferenceChange(checked)}
                    />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <p className="text-[10px] text-muted-foreground">
                      {t(notificationAvailability === 'ready'
                        ? 'Browser notification permission granted.'
                        : notificationAvailability === 'prompt'
                          ? 'Permission is required before browser notifications can appear.'
                          : notificationAvailability === 'blocked'
                            ? 'Allow notifications for this site in browser settings'
                            : notificationAvailability === 'insecure'
                              ? 'Desktop notifications require HTTPS or localhost'
                              : notificationAvailability === 'unsupported'
                                ? 'This browser does not support desktop notifications'
                                : 'Checking browser notification support...')}
                    </p>
                    {notificationsEnabled && notificationAvailability === 'prompt' ? (
                      <Button type="button" variant="outline" size="sm" disabled={notificationBusy} onClick={() => void onRequestNotificationPermission()}>
                        {notificationBusy ? <LoaderCircle className="animate-spin" /> : null}{t('Allow browser notifications')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
              <div>
                <p className="mb-3 text-xs font-semibold">{t('Runtime settings')}</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-border p-3 sm:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-medium">{t('Model list')}</p>
                        <p className="mt-1 text-[10px] text-muted-foreground">{t('Refresh available models now without restarting Agent Manager.')}</p>
                      </div>
                      <Button type="button" variant="outline" size="sm" disabled={disabled || refreshingModels} onClick={() => void refreshModels()}>
                        <RefreshCw className={refreshingModels ? 'animate-spin' : ''} />
                        {refreshingModels ? t('Updating models…') : t('Update model list')}
                      </Button>
                    </div>
                    {modelRefreshResult ? (
                      <p role={modelRefreshResult.warning ? 'alert' : 'status'} className={`mt-2 text-xs ${modelRefreshResult.warning ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {modelRefreshResult.message}
                      </p>
                    ) : null}
                  </div>
                  {open ? <NativeAuthSettings client={client} /> : null}
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="configuration-jev-key">{t('Jev API key')}</FieldLabel>
                    <div className="flex gap-2">
                      <Input form={formId} id="configuration-jev-key" type="password" autoComplete="off" value={jevApiKey} onChange={(event) => { setJevApiKey(event.target.value); setClearJevApiKey(false); }} placeholder={configuration?.jevApiKeyConfigured && !clearJevApiKey ? t('Key configured; leave blank to keep it') : t('Leave blank to disable Jev')} />
                      {configuration?.jevApiKeyConfigured && !clearJevApiKey ? <Button type="button" variant="outline" onClick={() => { setJevApiKey(''); setClearJevApiKey(true); }}>{t('Remove key')}</Button> : null}
                    </div>
                    <p className="text-[10px] text-muted-foreground">{t('Jev may check direct agent messages and continue an RD Agent after a Run. Without a key or if a message check fails, messages are delivered normally. The key is stored in workspace configuration and hidden from API responses.')}</p>
                  </Field>
                  <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3 sm:col-span-2">
                    <div>
                      <p className="text-xs font-medium">{t('Code Factory commit attribution')}</p>
                      <p className="mt-1 text-[10px] text-muted-foreground">{t('Add the code-factory-bot co-author trailer to commits created by RD Agents. Changes apply to subsequent Runs.')}</p>
                    </div>
                    <Switch
                      aria-label={t('Code Factory commit attribution')}
                      checked={values.commitCoAuthorEnabled}
                      onCheckedChange={(checked) => update('commitCoAuthorEnabled', checked)}
                    />
                  </div>
                  <Field>
                    <FieldLabel htmlFor="configuration-reconcile-interval">{t('PR reconcile interval (seconds)')}</FieldLabel>
                    <Input form={formId} id="configuration-reconcile-interval" type="number" min="0" max="2147483" step="1" value={values.pullRequestReconcileIntervalSeconds} onChange={(event) => update('pullRequestReconcileIntervalSeconds', Number(event.target.value))} required />
                    <p className="text-[10px] text-muted-foreground">{t('Use 0 to disable GitHub polling.')}</p>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-log-level">{t('Log level')}</FieldLabel>
                    <NativeSelect form={formId} id="configuration-log-level" value={values.logLevel} onChange={(event) => update('logLevel', event.target.value as AgentManagerConfiguration['logLevel'])}>
                      <NativeSelectOption value="debug">debug</NativeSelectOption>
                      <NativeSelectOption value="info">info</NativeSelectOption>
                      <NativeSelectOption value="warn">warn</NativeSelectOption>
                      <NativeSelectOption value="error">error</NativeSelectOption>
                      <NativeSelectOption value="silent">silent</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-attachment-retention">{t('Attachment retention (days)')}</FieldLabel>
                    <Input form={formId} id="configuration-attachment-retention" type="number" min="1" max="36500" step="1" value={values.attachmentRetentionDays} onChange={(event) => update('attachmentRetentionDays', Number(event.target.value))} required />
                    <p className="text-[10px] text-muted-foreground">{t('Uploaded and Agent-published attachments expire from their upload time. Default: 7 days. Cleanup runs daily and when this setting is saved.')}</p>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-cancelled-retention">{t('Cancelled requirement retention (days)')}</FieldLabel>
                    <Input form={formId} id="configuration-cancelled-retention" type="number" min="0" max="36500" step="1" value={values.cancelledRequirementRetentionDays} onChange={(event) => update('cancelledRequirementRetentionDays', Number(event.target.value))} required />
                    <p className="text-[10px] text-muted-foreground">{t('Use 0 to purge cancelled requirements immediately.')}</p>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-done-retention">{t('Done requirement retention (days)')}</FieldLabel>
                    <Input form={formId} id="configuration-done-retention" type="number" min="0" max="36500" step="1" value={values.doneRequirementRetentionDays} onChange={(event) => update('doneRequirementRetentionDays', Number(event.target.value))} required />
                    <p className="text-[10px] text-muted-foreground">{t('Use 0 to purge done requirements immediately.')}</p>
                  </Field>
                </div>
              </div>
              <div>
                <p className="mb-3 text-xs font-semibold">{t('Startup settings')}</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="configuration-host">{t('Listen host')}</FieldLabel>
                    <Input form={formId} id="configuration-host" value={values.host} onChange={(event) => update('host', event.target.value)} required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-port">{t('Listen port')}</FieldLabel>
                    <Input form={formId} id="configuration-port" type="number" min="1" max="65535" step="1" value={values.port} onChange={(event) => update('port', Number(event.target.value))} required />
                  </Field>
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="configuration-origin">{t('Allowed CORS origin')}</FieldLabel>
                    <Input form={formId} id="configuration-origin" value={values.allowedOrigin ?? ''} onChange={(event) => update('allowedOrigin', event.target.value.trim() ? event.target.value : null)} placeholder={t('Leave empty to disable CORS')} />
                  </Field>
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="configuration-database">{t('Database path')}</FieldLabel>
                    <Input form={formId} id="configuration-database" value={values.databasePath ?? ''} onChange={(event) => update('databasePath', event.target.value.trim() ? event.target.value : null)} placeholder={workspace?.databasePath ?? t('Use workspace default')} />
                  </Field>
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="configuration-log-file">{t('Log file path')}</FieldLabel>
                    <Input form={formId} id="configuration-log-file" value={values.logFilePath ?? ''} onChange={(event) => update('logFilePath', event.target.value.trim() ? event.target.value : null)} placeholder={workspace?.logFilePath ?? t('Use workspace default')} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-log-size">{t('Log rotation size')}</FieldLabel>
                    <Input form={formId} id="configuration-log-size" value={values.logMaxSize} onChange={(event) => update('logMaxSize', event.target.value)} required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="configuration-log-files">{t('Log retention')}</FieldLabel>
                    <Input form={formId} id="configuration-log-files" value={values.logMaxFiles} onChange={(event) => update('logMaxFiles', event.target.value)} required />
                  </Field>
                  <label className="flex items-center gap-2 text-xs sm:col-span-2">
                    <input form={formId} type="checkbox" checked={values.openDashboard} onChange={(event) => update('openDashboard', event.target.checked)} />
                    {t('Open dashboard when Agent Manager starts')}
                  </label>
                </div>
              </div>
              {configuration?.path ? <p className="break-all font-mono text-[10px] text-muted-foreground">{t('Configuration file')}: {configuration.path}</p> : null}
              {error ? <p className="text-xs text-destructive">{error}</p> : null}
            </FieldGroup>
          ) : <p className="my-6 text-xs text-muted-foreground">{t('Configuration unavailable')}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
            <Button form={formId} type="submit" disabled={!values || submitting}>{submitting ? <LoaderCircle className="animate-spin" /> : null}{t('Save')}</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const AgentTimerDialog = memo(function AgentTimerDialog({
  timers,
  disabled,
  busy,
  onCreate,
  onCancel,
}: {
  timers: AgentTimerDto[];
  disabled: boolean;
  busy: boolean;
  onCreate: (input: { description: string; schedule: 'once' | 'recurring'; intervalSeconds: number }) => Promise<void>;
  onCancel: (timerId: string) => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [selectedTimerId, setSelectedTimerId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [schedule, setSchedule] = useState<'once' | 'recurring'>('once');
  const [amount, setAmount] = useState(1);
  const [unit, setUnit] = useState<'minutes' | 'hours' | 'days'>('hours');
  const active = timers.filter((timer) => timer.status === 'active');
  const selectedTimer = active.find((timer) => timer.id === selectedTimerId);
  const secondsPerUnit = unit === 'minutes' ? 60 : unit === 'hours' ? 3_600 : 86_400;
  const intervalSeconds = amount * secondsPerUnit;
  const normalizedDescription = description.trim();
  const valid = normalizedDescription.length > 0
    && normalizedDescription.length <= 500
    && Number.isInteger(amount)
    && amount > 0
    && intervalSeconds <= 31_536_000;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || disabled || busy) return;
    try {
      await onCreate({ description: normalizedDescription, schedule, intervalSeconds });
      setDescription('');
      setOpen(false);
    } catch {
      // The dashboard-level error banner reports the API error.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSelectedTimerId(null);
      }}
    >
      <DialogTrigger
        render={(
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 rounded-xl px-2 text-[10px] text-muted-foreground"
            disabled={disabled}
            aria-label={t('Scheduled wake-ups')}
          />
        )}
      >
        <Clock3 data-icon="inline-start" />
        {active.length > 0 ? t('{count} scheduled', { count: active.length }) : t('Schedule')}
      </DialogTrigger>
      <DialogContent className="min-w-0 overflow-x-hidden sm:max-w-lg">
        {selectedTimer ? (
          <>
            <AgentTimerDetails timer={selectedTimer} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSelectedTimerId(null)}>
                <ArrowLeft data-icon="inline-start" />{t('Back to schedules')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
        <DialogHeader>
          <DialogTitle>{t('Scheduled wake-ups')}</DialogTitle>
        </DialogHeader>

        <div className="my-4 min-w-0 space-y-2">
          <p className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Active schedules')}</p>
          {active.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-[10px] text-muted-foreground">
              {t('No scheduled wake-ups')}
            </div>
          ) : active.map((timer) => (
            <div key={timer.id} className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-xl border border-border bg-muted/30 p-1.5">
              <button
                type="button"
                className="group flex w-0 min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-background/70"
                aria-label={`${t('Timer details')}: ${timer.description}`}
                onClick={() => setSelectedTimerId(timer.id)}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/8 text-primary"><Clock3 className="size-3.5" /></span>
                <span className="min-w-0 flex-1 overflow-hidden">
                <span className="block truncate text-xs font-medium group-hover:underline">
                  {timer.description}
                </span>
                <span className="mt-0.5 block truncate text-[9px] text-muted-foreground">
                  {timer.schedule === 'once'
                    ? t('Once after {duration}', { duration: formatDuration(timer.intervalSeconds, t) })
                    : t('Every {duration}', { duration: formatDuration(timer.intervalSeconds, t) })}
                  {timer.nextFireAt ? ` · ${t('Next wake-up: {time}', { time: formatTime(timer.nextFireAt, locale) })}` : null}
                </span>
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t('Cancel scheduled wake-up')}
                onClick={() => void onCancel(timer.id).catch(() => undefined)}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>

        <form className="min-w-0" onSubmit={submit}>
          <FieldGroup className="gap-4 border-t border-border pt-4">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-description`}>{t('Timer description')}</FieldLabel>
              <Textarea
                id={`${fieldId}-description`}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={500}
                required
                placeholder={t('For example: check the compiler status')}
              />
              <p className="text-[10px] text-muted-foreground">{t('The RD Agent receives this description when the timer fires.')}</p>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor={`${fieldId}-schedule`}>{t('Pattern')}</FieldLabel>
                <NativeSelect
                  id={`${fieldId}-schedule`}
                  value={schedule}
                  onChange={(event) => setSchedule(event.target.value as 'once' | 'recurring')}
                >
                  <NativeSelectOption value="once">{t('One time')}</NativeSelectOption>
                  <NativeSelectOption value="recurring">{t('Recurring')}</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-amount`}>{t('Delay / interval')}</FieldLabel>
                <div className="flex gap-2">
                  <Input
                    id={`${fieldId}-amount`}
                    type="number"
                    min="1"
                    step="1"
                    value={amount}
                    onChange={(event) => setAmount(Number(event.target.value))}
                    required
                  />
                  <NativeSelect className="w-24 shrink-0" value={unit} onChange={(event) => setUnit(event.target.value as typeof unit)}>
                    <NativeSelectOption value="minutes">{t('Minutes')}</NativeSelectOption>
                    <NativeSelectOption value="hours">{t('Hours')}</NativeSelectOption>
                    <NativeSelectOption value="days">{t('Days')}</NativeSelectOption>
                  </NativeSelect>
                </div>
              </Field>
            </div>
            <p className="text-[10px] text-muted-foreground">{t('The first wake-up occurs after this interval. Recurring schedules then repeat at the same interval.')}</p>
          </FieldGroup>
          <DialogFooter className="mt-5">
            <DialogClose render={<Button type="button" variant="outline" />}>{t('Close')}</DialogClose>
            <Button type="submit" disabled={!valid || busy}>{busy ? <LoaderCircle className="animate-spin" /> : <Clock3 />}{t('Schedule wake-up')}</Button>
          </DialogFooter>
        </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
});

function ComposerAttachment({ attachment, onRemove }: { attachment: DraftAttachment; onRemove: () => void }) {
  const { t } = useI18n();
  const imageRef = useRef<HTMLImageElement>(null);
  const hasPreview = previewableImageTypes.has(attachment.file.type);
  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const url = URL.createObjectURL(attachment.file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [attachment.file]);

  return (
    <div className={`group relative h-16 shrink-0 overflow-hidden rounded-xl border border-border bg-muted ${hasPreview ? 'w-16' : 'w-48'}`}>
      {hasPreview ? (
        // oxlint-disable-next-line next/no-img-element -- Blob previews cannot use the framework image optimizer.
        <img ref={imageRef} alt={attachment.file.name} className="size-full object-cover" />
      ) : (
        <div className="flex size-full items-center gap-2.5 px-3 pr-8">
          <FileText className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block truncate text-[10px] font-medium">{attachment.file.name}</span>
            <span className="mt-0.5 block text-[9px] text-muted-foreground">{formatBytes(attachment.file.size)}</span>
          </span>
        </div>
      )}
      <button
        type="button"
        className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-black/65 text-white opacity-80 transition hover:opacity-100"
        aria-label={t('Remove {name}', { name: attachment.file.name })}
        onClick={onRemove}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

// Keep draft subscriptions below RequirementDetail so typing does not re-render the conversation history.
function RequirementComposer({
  phone,
  offline,
  apiUrl,
  requirement,
  agentTimers,
  busy,
  inputRef,
  standalone = false,
  onStart,
  onReply,
  onDelete,
  onConfirm,
  onCreateAgentTimer,
  onCancelAgentTimer,
  onSent,
}: {
  phone: boolean;
  offline: boolean;
  apiUrl: string;
  requirement: RequirementDto;
  agentTimers: AgentTimerDto[];
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  standalone?: boolean;
  onStart: (message?: string, attachments?: File[]) => Promise<void>;
  onReply: (message: string, attachments?: File[]) => Promise<void>;
  onDelete: () => void;
  onConfirm: () => Promise<void>;
  onCreateAgentTimer: (
    input: { description: string; schedule: 'once' | 'recurring'; intervalSeconds: number },
  ) => Promise<void>;
  onCancelAgentTimer: (timerId: string) => Promise<void>;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const { draft, ready, storageUnavailable, updateDraft, flushDraft, clearSentDraft } = useRequirementDraft(apiUrl, requirement.id);
  const { message, attachments: draftAttachments } = draft;
  const [tools, setTools] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!phone || !input || CSS.supports('field-sizing', 'content')) return;
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
    return () => { input.style.removeProperty('height'); };
  }, [inputRef, message, phone]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const canWrite = ready && requirement.status !== 'cancelled';

  async function submit(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    const body = message.trim();
    if (offline || (!body && draftAttachments.length === 0) || !canWrite || busy || submittingRef.current) return;
    submittingRef.current = true;
    const attachmentFiles = draftAttachments.map((attachment) => attachment.file);
    try {
      setSendFailed(false);
      await flushDraft();
      if (requirement.status === 'todo') await onStart(body || undefined, attachmentFiles);
      else await onReply(body, attachmentFiles);
      await clearSentDraft(draft);
      setTools(false);
      onSent();
      setAttachmentError(null);
    } catch {
      // A dropped response can mean the reply was accepted. Never retry it automatically.
      setSendFailed(true);
    } finally {
      submittingRef.current = false;
    }
  }

  function addAttachments(files: File[]) {
    if (!canWrite || busy) return;
    const remaining = maxAttachmentsPerMessage - draftAttachments.length;
    if (files.some((file) => file.size > maxAttachmentBytes)) {
      setAttachmentError(t('Each attachment must be 20 MB or smaller.'));
      return;
    }
    if (files.length > remaining) {
      setAttachmentError(t('Each message supports up to {count} attachments.', { count: maxAttachmentsPerMessage }));
      return;
    }
    updateDraft({
      ...draft,
      attachments: [...draftAttachments, ...files.map((file) => ({
        id: crypto.randomUUID(),
        file,
      }))],
    });
    setAttachmentError(null);
  }

  function removeAttachment(id: string) {
    updateDraft({ ...draft, attachments: draftAttachments.filter((attachment) => attachment.id !== id) });
    setAttachmentError(null);
  }

  return (
    <div className={phone ? 'phone-composer' : `max-h-[60dvh] min-h-0 shrink-0 overflow-y-auto border-t border-border px-4 py-3 sm:px-6 ${standalone ? 'bg-background' : 'bg-card'}`}>
      {phone && sendFailed && <p role="alert" className="mb-2 text-xs text-destructive">{t('Check the conversation before sending again.')}</p>}
      {!phone && requirement.status === 'waiting_confirmation' ? (
        <div className="mb-2.5 flex items-center justify-between gap-3 rounded-xl border border-violet-500/15 bg-violet-500/7 px-3 py-2 text-[10px] text-violet-700 dark:text-violet-300">
          <span>{t(requirement.session.state === 'failed'
            ? 'The RD Run failed. Review the error, retry, or confirm the Requirement if the work is complete.'
            : 'The RD Run is awaiting confirmation. Review the work, reply to continue, or confirm completion.')}</span>
          <Button size="xs" className="shrink-0" disabled={busy} onClick={() => void onConfirm().catch(() => undefined)}><Check data-icon="inline-start" />{t('Complete')}</Button>
        </div>
      ) : null}
      <form
        className={phone ? undefined : 'rounded-2xl border border-input bg-background p-2 shadow-[0_3px_16px_oklch(0.18_0.02_255/0.07)] transition focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15'}
        onSubmit={submit}
      >
        {draftAttachments.length > 0 ? (
          <div className="col-span-full mb-1.5 flex gap-2 overflow-x-auto px-1 pt-1">
            {draftAttachments.map((attachment) => (
              <ComposerAttachment key={attachment.id} attachment={attachment} onRemove={() => removeAttachment(attachment.id)} />
            ))}
          </div>
        ) : null}
        <Textarea
          ref={inputRef}
          rows={phone ? 1 : undefined}
          onFocus={phone ? () => setTools(false) : undefined}
          aria-label={t('Reply to RD Agent')}
          value={message}
          onChange={(event) => {
            if (sendFailed) setSendFailed(false);
            updateDraft({ ...draft, message: event.target.value });
          }}
          onPaste={(event) => {
            const attachments = Array.from(event.clipboardData.files);
            if (attachments.length === 0) return;
            event.preventDefault();
            addAttachments(attachments);
          }}
          onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length === 0) return;
            event.preventDefault();
            addAttachments(Array.from(event.dataTransfer.files));
          }}
          onKeyDown={(event) => {
            if (!phone && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          disabled={!canWrite || busy}
          className="max-h-[min(9rem,20dvh)] min-h-14 resize-none border-0 bg-transparent px-2 py-1.5 text-xs shadow-none focus-visible:border-transparent focus-visible:ring-0 disabled:bg-transparent"
          placeholder={phone ? t(requirement.status === 'todo' ? 'Add instructions to start…' : requirement.status === 'done' ? 'Reply to reopen…' : 'Reply to RD Agent') : requirement.status === 'todo'
            ? t('Add instructions and start; paste or drop attachments…')
            : requirement.status === 'done'
              ? t('Reply to reactivate this completed requirement; paste or drop attachments…')
              : requirement.session.state === 'running'
                ? t('Send a message or attachment to steer the running Agent…')
                : canWrite
                  ? t('Reply to the RD Agent; paste or drop attachments…')
                  : t('Replies are unavailable in the current state')}
        />
        {phone && (
          <Button type="button" variant="ghost" size="icon" className="col-start-1 row-start-2 rounded-full bg-muted"
            aria-label={t('Message tools')} aria-expanded={tools} onClick={() => setTools(value => !value)}>
            {tools ? <X /> : <Plus />}
          </Button>
        )}
        <div className={phone ? 'contents' : 'mt-1 flex items-center justify-between gap-3 px-1'}>
          <div className={phone ? (tools ? 'phone-options' : 'hidden') : 'flex min-w-0 items-center gap-2'}>
            <input
              ref={attachmentInputRef}
              type="file"
              className="sr-only"
              multiple
              disabled={!canWrite || busy}
              onChange={(event) => {
                addAttachments(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = '';
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size={phone ? 'sm' : 'icon-sm'}
              className="rounded-xl text-muted-foreground"
              disabled={!canWrite || busy || draftAttachments.length >= maxAttachmentsPerMessage}
              aria-label={t('Add attachment')}
              onClick={() => attachmentInputRef.current?.click()}
            >
              <Paperclip />{phone && t('Add attachment')}
            </Button>
            <AgentTimerDialog
              timers={agentTimers}
              disabled={requirement.status === 'done' || requirement.status === 'cancelled'}
              busy={busy}
              onCreate={onCreateAgentTimer}
              onCancel={onCancelAgentTimer}
            />
            {phone && tools && (
              <PhoneQuickReplies apiUrl={apiUrl} id={requirement.id} busy={busy || !canWrite} inputRef={inputRef} />
            )}
            {!phone && <span className="truncate text-[9px] text-muted-foreground">{t('Enter to send · Up to 6 attachments')}</span>}
          </div>
          <Button type="submit" size="icon-sm" className={phone ? 'col-start-3 row-start-2 rounded-full' : 'rounded-xl'} disabled={offline || !canWrite || busy || (!message.trim() && draftAttachments.length === 0)} aria-label={t('Send reply')}>
            {busy ? <LoaderCircle className="animate-spin" /> : <Send />}
          </Button>
        </div>
      </form>
      {storageUnavailable ? <p className="mt-1.5 px-1 text-[10px] text-amber-700 dark:text-amber-300">{t('Browser storage is unavailable. This draft is kept only until this tab closes or reloads.')}</p> : null}
      {attachmentError ? <p className="mt-1.5 px-1 text-[10px] text-destructive">{attachmentError}</p> : null}
      {!phone && requirement.status === 'todo' ? (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => void onStart()}>
            <Play data-icon="inline-start" />{t('Start without additional instructions')}
          </Button>
          <DeleteRequirementDialog requirement={requirement} busy={busy} onDelete={onDelete} />
        </div>
      ) : null}
    </div>
  );
}

function AgentTracePanel({ requirementId, runs, tracesByRun, loadedRequirementIds, onLoadTrace }: {
  requirementId: string;
  runs: AgentRunDto[];
  tracesByRun: Readonly<Record<string, AgentTraceEventDto[] | undefined>>;
  loadedRequirementIds: ReadonlySet<string>;
  onLoadTrace: (requirementId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestedRequirementIdsRef = useRef(new Set<string>());
  const sessionRuns = useMemo(
    () => runs.filter((run) => run.role === 'rd' && run.sessionId !== null),
    [runs],
  );
  const runIds = useMemo(() => new Set(sessionRuns.map((run) => run.id)), [sessionRuns]);
  const trace = useMemo(
    () => collectRequirementAgentTrace(runIds, tracesByRun),
    [runIds, tracesByRun],
  );
  const runningRunIds = useMemo(
    () => new Set(sessionRuns.filter((run) => run.status === 'running').map((run) => run.id)),
    [sessionRuns],
  );
  const running = runningRunIds.size > 0;

  const requestTrace = useCallback(() => {
    if (requestedRequirementIdsRef.current.has(requirementId)) return;
    requestedRequirementIdsRef.current.add(requirementId);
    setLoadError(null);
    void onLoadTrace(requirementId)
      .catch((caught: unknown) => {
        setLoadError(caught instanceof Error ? caught.message : t('Failed to load Agent trace'));
      });
  }, [onLoadTrace, requirementId, t]);

  useEffect(() => {
    if (loadedRequirementIds.has(requirementId)) return;
    requestTrace();
  }, [loadedRequirementIds, requestTrace, requirementId]);

  const loading = !loadedRequirementIds.has(requirementId) && loadError === null;

  return (
    <section aria-labelledby="agent-trace">
      <div className="mb-2.5 flex items-center gap-2">
        <Terminal className="size-3.5 text-muted-foreground" />
        <h3 id="agent-trace" className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Agent trace')}</h3>
        <Badge variant="secondary" className="h-5 min-w-5 justify-center px-1.5 font-mono text-[9px]">{trace.length}</Badge>
      </div>
      <div className="rounded-xl border border-border/80 bg-card px-3.5 py-3">
        {loading ? (
          <div className="flex items-center justify-center gap-2 px-4 py-8 text-[10px] text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />{t('Loading Agent trace')}
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-[10px] text-destructive">
            <span>{loadError}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                requestedRequirementIdsRef.current.delete(requirementId);
                requestTrace();
              }}
            >
              <RotateCcw data-icon="inline-start" />{t('Retry trace')}
            </Button>
          </div>
        ) : trace.length === 0 ? (
          <div className="px-4 py-8 text-center text-[10px] text-muted-foreground">
            {t(sessionRuns.length === 0
              ? 'This Session has no Runs yet.'
              : running
                ? 'Waiting for Agent trace events…'
                : 'No trace was captured for this Session.')}
          </div>
        ) : (
          <AgentTraceTimeline trace={trace} runningRunIds={runningRunIds} />
        )}
        {running && !loading && !loadError ? (
          <ThinkingLoader label={t('RD Agent is working')} className="mt-4" />
        ) : null}
      </div>
    </section>
  );
}

function RequirementDetail({
  phone,
  inbox,
  onNext,
  connection,
  error,
  syncWarning,
  syncTime,
  onReconnect,
  onSwitch,
  client,
  requirement,
  runs,
  tracesByRun,
  loadedTraceRequirementIds,
  messages,
  agentTimers,
  pullRequests,
  reviewRequests,
  modelCatalog,
  sandboxes,
  assignedWorkspace,
  messageLoading,
  hasOlderMessages,
  olderMessagesLoading,
  onLoadOlderMessages,
  messagesReady,
  busy,
  busyPullRequestId,
  detailMode,
  standalone = false,
  onOpenChange,
  onStart,
  onUpdateDetails,
  onUpdateAgentConfiguration,
  onReply,
  onDelete,
  onStop,
  onConfirm,
  onReview,
  onCreateAgentTimer,
  onCancelAgentTimer,
  onLoadTrace,
  apiUrl,
}: {
  phone: boolean;
  inbox: PhoneInbox | null;
  onNext?: () => void;
  connection: ConnectionState;
  error: string | null;
  syncWarning: string | null;
  syncTime: string | null;
  onReconnect: () => void;
  onSwitch: () => void;
  client: AgentManagerClient;
  requirement: RequirementDto | null;
  runs: AgentRunDto[];
  tracesByRun: Readonly<Record<string, AgentTraceEventDto[] | undefined>>;
  loadedTraceRequirementIds: ReadonlySet<string>;
  messages: RequirementMessageDto[];
  agentTimers: AgentTimerDto[];
  pullRequests: PullRequestDto[];
  reviewRequests: ReviewRequestDto[];
  modelCatalog: AgentModelCatalogDto | null;
  sandboxes: SandboxDto[];
  assignedWorkspace: SandboxDto | null;
  messageLoading: boolean;
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  onLoadOlderMessages: () => Promise<void>;
  messagesReady: boolean;
  busy: boolean;
  busyPullRequestId: string | null;
  detailMode: RequirementDetailMode;
  standalone?: boolean;
  onOpenChange: (open: boolean) => void;
  onStart: (message?: string, attachments?: File[]) => Promise<void>;
  onUpdateDetails: (input: { title: string; description: string }) => Promise<void>;
  onUpdateAgentConfiguration: (input: RequirementAgentConfigurationUpdate) => Promise<void>;
  onReply: (message: string, attachments?: File[]) => Promise<void>;
  onDelete: () => void;
  onStop: () => Promise<void>;
  onConfirm: () => Promise<void>;
  onReview: (pullRequestId: string, configuration: AgentConfiguration) => Promise<void>;
  onCreateAgentTimer: (
    input: { description: string; schedule: 'once' | 'recurring'; intervalSeconds: number },
  ) => Promise<void>;
  onCancelAgentTimer: (timerId: string) => Promise<void>;
  onLoadTrace: (requirementId: string) => Promise<void>;
  apiUrl: string;
}) {
  const { locale, t } = useI18n();
  const [newMessages, setNewMessages] = useState<{ requirementId: string; count: number } | null>(null);
  const [scrollToBottomRequirementId, setScrollToBottomRequirementId] = useState<string | null>(null);
  const [scrollToTopRequirementId, setScrollToTopRequirementId] = useState<string | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const followsLatestRef = useRef(true);
  const readingPositions = useRef<Partial<Record<RequirementDetailMode, number>>>({});
  const switchPhoneMode = () => {
    const viewport = scrollViewportRef.current;
    if (viewport && isAwayFromConversationBottom(viewport)) {
      readingPositions.current[detailMode] = viewport.scrollTop;
    } else {
      delete readingPositions.current[detailMode];
    }
    onSwitch();
  };
  useLayoutEffect(() => {
    if (!phone) return;
    const top = readingPositions.current[detailMode];
    followsLatestRef.current = top === undefined;
    const viewport = scrollViewportRef.current;
    if (viewport) viewport.scrollTop = top ?? viewport.scrollHeight;
  }, [phone, detailMode]);
  // The sheet portal can mount after its parent's layout effects.
  const phoneViewportRef = useCallback((scroller: HTMLDivElement | null) => {
    scrollViewportRef.current = scroller;
    if (!scroller) return;
    const unbind = bindPhoneViewport(scroller, () => followsLatestRef.current);
    return () => {
      scrollViewportRef.current = null;
      unbind?.();
    };
  }, []);
  const previousTraceEventCountRef = useRef<number | undefined>(undefined);
  const initializedRequirementIdRef = useRef<string | undefined>(undefined);
  const loadedRequirementIdRef = useRef<string | undefined>(undefined);
  const previousLatestSequenceRef = useRef(0);
  const prependScrollRef = useRef<{ firstSequence: number; height: number; top: number } | null>(null);
  const requirementId = requirement?.id;
  const { divider, positionUnread } = usePhoneReading(
    inbox, requirementId, scrollViewportRef, detailMode === 'conversation' && messagesReady, messages.at(-1)?.sequence,
  );
  const goToUnread = useCallback(() => {
    if (!positionUnread()) return false;
    const viewport = scrollViewportRef.current;
    if (viewport) followsLatestRef.current = !isAwayFromConversationBottom(viewport);
    return true;
  }, [positionUnread]);
  const activeRdRun = runs.find((run) => run.role === 'rd' && run.status === 'running');
  const newMessageCount = newMessages && newMessages.requirementId === requirementId
    ? newMessages.count
    : 0;
  const showScrollToBottom = scrollToBottomRequirementId === requirementId;
  const showScrollToTop = scrollToTopRequirementId === requirementId;
  const traceEventCount = useMemo(() => {
    if (detailMode !== 'trace') return 0;
    return runs.reduce(
      (count, run) => count + (
        run.role === 'rd' && run.sessionId !== null
          ? tracesByRun[run.id]?.length ?? 0
          : 0
      ),
      0,
    );
  }, [detailMode, runs, tracesByRun]);

  const scrollToLatest = useCallback(() => {
    followsLatestRef.current = true;
    setNewMessages(null);
    setScrollToBottomRequirementId(null);
    const viewport = scrollViewportRef.current;
    if (viewport) viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'auto' });
  }, []);

  const scrollToTop = useCallback(() => {
    followsLatestRef.current = false;
    setScrollToTopRequirementId(null);
    scrollViewportRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const loadOlderMessages = useCallback(() => {
    const viewport = scrollViewportRef.current;
    const firstSequence = messages[0]?.sequence;
    if (viewport && firstSequence !== undefined) {
      followsLatestRef.current = false;
      prependScrollRef.current = { firstSequence, height: viewport.scrollHeight, top: viewport.scrollTop };
    }
    void onLoadOlderMessages();
  }, [messages, onLoadOlderMessages]);

  useLayoutEffect(() => {
    const previous = prependScrollRef.current;
    const viewport = scrollViewportRef.current;
    if (previous && viewport && messages[0] && messages[0].sequence < previous.firstSequence) {
      viewport.scrollTop = previous.top + viewport.scrollHeight - previous.height;
      prependScrollRef.current = null;
    }
  }, [messages]);

  const updateScrollPosition = useCallback((viewport: HTMLDivElement) => {
    const awayFromBottom = isAwayFromConversationBottom(viewport);
    const followsLatest = !awayFromBottom;
    followsLatestRef.current = followsLatest;
    if (detailMode === 'conversation' && followsLatest && newMessageCount > 0) {
      setNewMessages(null);
    }
    setScrollToBottomRequirementId(
      requirementId && awayFromBottom ? requirementId : null,
    );
    setScrollToTopRequirementId(
      requirementId && isAwayFromConversationTop(viewport) ? requirementId : null,
    );
  }, [detailMode, newMessageCount, requirementId]);

  useEffect(() => {
    if (detailMode !== 'trace' || !requirementId) {
      previousTraceEventCountRef.current = undefined;
      return;
    }
    const previousEventCount = previousTraceEventCountRef.current;
    previousTraceEventCountRef.current = traceEventCount;
    const frame = window.requestAnimationFrame(() => {
      const viewport = scrollViewportRef.current;
      if (!viewport) return;
      if (shouldAutoScrollTrace(previousEventCount, traceEventCount, followsLatestRef.current)) {
        scrollToLatest();
      } else {
        updateScrollPosition(viewport);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detailMode, requirementId, scrollToLatest, traceEventCount, updateScrollPosition]);

  useEffect(() => {
    if (detailMode !== 'conversation') return;
    if (!requirementId) {
      followsLatestRef.current = true;
      initializedRequirementIdRef.current = undefined;
      loadedRequirementIdRef.current = undefined;
      previousLatestSequenceRef.current = 0;
      return;
    }
    if (messageLoading) {
      loadedRequirementIdRef.current = requirementId;
      return;
    }
    if (
      (loadedRequirementIdRef.current !== requirementId && !(phone && messagesReady))
      || messages.some((item) => item.requirementId !== requirementId)
    ) return;

    const isInitialLoad = initializedRequirementIdRef.current !== requirementId;
    const addedMessageCount = isInitialLoad
      ? 0
      : countAppendedMessages(previousLatestSequenceRef.current, messages);
    initializedRequirementIdRef.current = requirementId;
    previousLatestSequenceRef.current = Math.max(
      previousLatestSequenceRef.current,
      messages.at(-1)?.sequence ?? 0,
    );

    if (isInitialLoad || (addedMessageCount > 0 && followsLatestRef.current)) {
      const frame = window.requestAnimationFrame(() => {
        if (isInitialLoad && phone && goToUnread()) return;
        scrollToLatest();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    if (addedMessageCount > 0) {
      const frame = window.requestAnimationFrame(() => {
        setNewMessages((current) => followsLatestRef.current
          ? null
          : {
              requirementId,
              count: (current?.requirementId === requirementId ? current.count : 0) + addedMessageCount,
            });
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [detailMode, goToUnread, messageLoading, messages, messagesReady, phone, requirementId, scrollToLatest]);

  if (!requirement) return null;

  const workspaceName = requirement.sandboxId && requirement.sandboxId !== 'local'
    ? assignedWorkspace?.name ?? requirement.sandboxId
    : t('Default workspace');
  const Title = standalone ? 'h1' : SheetTitle;
  const Description = standalone ? 'p' : SheetDescription;

  const conversationLink = !standalone && detailMode === 'conversation' && (
    <a
      href={`?conversation=${encodeURIComponent(requirement.id)}&manager=${encodeURIComponent(apiUrl)}`}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ variant: 'ghost', size: 'icon-sm', className: phone ? 'size-11' : 'absolute top-3 right-12' })}
      aria-label={t('Open conversation in a new page')}
      title={t('Open conversation in a new page')}
    >
      <ExternalLink />
    </a>
  );
  const header = (
        <SheetHeader className={`shrink-0 border-b border-border py-4 pl-5 sm:pl-6 ${standalone ? 'bg-background pr-5 sm:pr-6' : `max-h-[40dvh] overflow-y-auto bg-card ${detailMode === 'conversation' ? 'pr-24' : 'pr-12'}`}`}>
          <div className="mb-2.5 flex items-center gap-2">
            <Badge variant="outline" className="font-mono text-[10px]">REQ-{shortId(requirement.id)}</Badge>
            <Badge variant="secondary" className="text-[10px]">{t(statusLabel[requirement.status])}</Badge>
            <span className="ml-auto flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span className={`size-2 rounded-full ${stateDot[requirement.session.state]}`} />
              {t(stateLabel[requirement.session.state])}
            </span>
            {phone && conversationLink}
          </div>
          <Title className="text-xl leading-7 font-semibold tracking-[-0.025em]">{requirement.title}</Title>
          <Description className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span>{agentConfigurationLabel(requirement)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">ses-{shortId(requirement.session.id)}</span>
            <span aria-hidden="true">·</span>
            <span className="max-w-full truncate" title={assignedWorkspace?.cwd ?? undefined}>
              {workspaceName}
            </span>
          </Description>
          {(requirement.status === 'todo' || requirement.status === 'waiting_confirmation')
            && requirement.session.state !== 'running' ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {requirement.status === 'todo' ? (
                <EditRequirementDetailsDialog
                  requirement={requirement}
                  busy={busy}
                  onUpdate={onUpdateDetails}
                />
              ) : null}
              <EditRequirementAgentConfigurationDialog
                client={client}
                requirement={requirement}
                busy={busy}
                modelCatalog={modelCatalog}
                sandboxes={sandboxes}
                onUpdate={onUpdateAgentConfiguration}
              />
            </div>
          ) : null}
        </SheetHeader>
  );

  const offline = phone && connection !== 'online';
  const phoneHeader = phone && (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b bg-card px-1 py-1.5">
        <Button variant="ghost" size="icon" aria-label={t('Back to dashboard')}
          onClick={() => standalone ? window.location.assign(window.location.pathname) : onOpenChange(false)}>
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base leading-5 font-semibold">{requirement.title}</div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-2 rounded-full ${stateDot[requirement.session.state]}`} />
            {t(detailMode === 'trace' ? 'Agent trace' : stateLabel[requirement.session.state])}
            <span className="truncate">· {workspaceName}</span>
          </div>
        </div>
        <Button variant="ghost" size="icon" onClick={switchPhoneMode}
          aria-label={t(detailMode === 'trace' ? 'Conversation' : 'Agent trace')}>
          {detailMode === 'trace' ? <MessagesSquare /> : <Activity />}
        </Button>
        <Button variant="ghost" className="px-2" onClick={scrollToTop}>{t('Details')}</Button>
        {onNext && <Button variant="secondary" className="px-2" onClick={onNext} disabled={busy}>{t('Next task')}</Button>}
      </div>
      {(offline || error || syncWarning) && (
        <div role="alert" className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 text-sm ${offline || error ? 'bg-destructive/5 text-destructive' : 'bg-amber-500/5 text-amber-800 dark:text-amber-300'}`}>
          <div className="min-w-0">
            <span className="line-clamp-2 [overflow-wrap:anywhere]">{offline ? t(connection === 'offline' ? 'Agent Manager offline' : 'Reconnecting') : error || syncWarning}</span>
            {offline && syncTime && <span className="text-xs text-muted-foreground">{syncTime}</span>}
          </div>
          <Button variant="ghost" onClick={onReconnect}><RefreshCw />{t(offline ? 'Reconnect' : 'Refresh')}</Button>
        </div>
      )}
    </>
  );

  const body = (
    <>
        {phone ? phoneHeader : !standalone ? header : null}

        <ScrollArea
          className={`min-h-0 flex-1 ${standalone ? 'bg-background' : 'bg-muted/15'}`}
          viewportRef={phone ? phoneViewportRef : scrollViewportRef}
          onViewportScroll={(event) => updateScrollPosition(event.currentTarget)}
          overlay={(
            <>
              {showScrollToTop && !phone ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="absolute top-4 right-4 z-10 rounded-full border border-border bg-background shadow-lg hover:bg-muted"
                  onClick={scrollToTop}
                >
                  <ArrowUp data-icon="inline-start" />
                  {t('Back to top')}
                </Button>
              ) : null}
              {showScrollToBottom && (detailMode === 'trace' || newMessageCount === 0) ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="absolute right-4 bottom-4 z-10 rounded-full border border-border bg-background shadow-lg hover:bg-muted"
                  onClick={scrollToLatest}
                >
                  {t('Back to bottom')}
                  <ArrowDown data-icon="inline-end" />
                </Button>
              ) : null}
              {detailMode === 'conversation' && newMessageCount > 0 ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-background shadow-lg hover:bg-muted"
                  onClick={() => { if (!phone || !goToUnread()) scrollToLatest(); }}
                >
                  {newMessageCount === 1
                    ? t('New message')
                    : t('{count} new messages', { count: newMessageCount })}
                  <ArrowDown data-icon="inline-end" />
                </Button>
              ) : null}
            </>
          )}
        >
          {standalone || phone ? header : null}
          <div className={phone ? 'min-w-0 px-4 py-3' : 'px-5 py-5 sm:px-6'}>
            {detailMode === 'trace' ? (
              <AgentTracePanel
                requirementId={requirement.id}
                runs={runs}
                tracesByRun={tracesByRun}
                loadedRequirementIds={loadedTraceRequirementIds}
                onLoadTrace={onLoadTrace}
              />
            ) : (
              <>
            <section className="rounded-xl border border-border/80 bg-card px-4 py-3.5">
              <p className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Requirement description')}</p>
              <div className="mt-1.5 text-xs leading-5">
                <MarkdownBody body={requirement.description} />
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/70 pt-3 text-[10px] text-muted-foreground sm:grid-cols-3">
                <div><dt className="sr-only">{t('Created at')}</dt><dd>{t('Created {time}', { time: formatTime(requirement.createdAt, locale) })}</dd></div>
                <div><dt className="sr-only">{t('Run count')}</dt><dd>{t('{count} Runs', { count: runs.length })}</dd></div>
                <div className="col-span-2 min-w-0 sm:col-span-1"><dt className="sr-only">{t('Native Session')}</dt><dd className="truncate" title={requirement.session.nativeSessionId ?? undefined}>{t('Native: {id}', { id: requirement.session.nativeSessionId ? shortId(requirement.session.nativeSessionId) : t('Not created') })}</dd></div>
              </dl>
            </section>

            {pullRequests.length > 0 ? (
              <section className="mt-5" aria-labelledby="linked-pull-requests">
                <div className="mb-2.5 flex items-center gap-2">
                  <GitPullRequest className="size-3.5 text-muted-foreground" />
                  <h3 id="linked-pull-requests" className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{t('Linked Pull Requests')}</h3>
                  <Badge variant="secondary" className="ml-1 h-5 min-w-5 justify-center px-1.5 font-mono text-[9px]">{pullRequests.length}</Badge>
                </div>
                <div className="space-y-2">
                  {pullRequests.map((pullRequest) => (
                    <RequirementPullRequestCard
                      key={pullRequest.id}
                      client={client}
                      requirement={requirement}
                      pullRequest={pullRequest}
                      activeReview={reviewRequests.find((review) => review.pullRequestId === pullRequest.id && review.status === 'running')}
                      busy={busyPullRequestId === pullRequest.id}
                      modelCatalog={modelCatalog}
                      onReview={(provider) => onReview(pullRequest.id, provider)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            <section className="mt-6" aria-labelledby="requirement-conversation">
              <div className="mb-4 flex items-center gap-2 border-b border-border/80 pb-3">
                <span className="grid size-7 place-items-center rounded-lg bg-primary/8 text-primary"><MessagesSquare className="size-3.5" /></span>
                <div>
                  <h3 id="requirement-conversation" className="text-xs font-semibold">{t('Activity and conversation')}</h3>
                  <p className="mt-0.5 text-[9px] text-muted-foreground">
                    {t(hasOlderMessages ? '{count} messages loaded' : '{count} messages', { count: messages.length })}
                  </p>
                </div>
              </div>

            {hasOlderMessages ? (
              <div className="mb-4 flex justify-center">
                <Button type="button" variant="outline" size="sm" disabled={olderMessagesLoading} onClick={loadOlderMessages}>
                  {olderMessagesLoading ? <LoaderCircle className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                  {t('Load earlier messages')}
                </Button>
              </div>
            ) : null}

            {messageLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />{t('Loading messages')}</div>
            ) : null}
            {!messageLoading && messages.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
                <Bot className="mx-auto size-5 text-muted-foreground" />
                <p className="mt-2 text-xs font-medium">{t('No Agent output yet')}</p>
              </div>
            ) : null}

            <div className="space-y-3" aria-live="polite">
            {messages.map((item) => {
              const human = item.author === 'human';
              const system = item.author === 'system';
              const reviewer = item.author === 'reviewer';
              const jev = item.author === 'jev';
              const relatedRd = item.author === 'rd_agent' && item.sourceRequirementId !== null;
              const attachments = item.attachments ?? [];
              const marker = phone && divider === item.sequence ? (
                <span className="mb-2 flex items-center gap-2 text-xs font-medium text-sky-700 before:h-px before:flex-1 before:bg-sky-500/35 after:h-px after:flex-1 after:bg-sky-500/35 dark:text-sky-300">
                  {t('Unread messages')}
                </span>
              ) : null;
              if (system) {
                return (
                  <article key={item.id} data-message-sequence={phone ? item.sequence : undefined} className="flex items-start gap-3 rounded-xl border border-sky-500/15 bg-sky-500/6 px-3.5 py-3 text-sky-950 dark:text-sky-100">
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-300"><Activity className="size-3.5" /></span>
                    <div className="min-w-0 flex-1">
                      {marker}
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-semibold">{t('System event')}</span>
                        <span className="shrink-0 text-[9px] text-muted-foreground">{formatTime(item.createdAt, locale)}</span>
                      </div>
                      {item.body ? <div className="mt-1 text-[11px] leading-5 break-words"><MarkdownBody body={item.body} /></div> : null}
                      {attachments.length > 0 ? <div className="mt-2"><MessageAttachments attachments={attachments} apiUrl={apiUrl} /></div> : null}
                    </div>
                  </article>
                );
              }
              return (
                <article key={item.id} data-message-sequence={phone ? item.sequence : undefined} data-author={phone ? item.author : undefined} className={`flex gap-3 ${human ? 'flex-row-reverse' : ''}`}>
                  {marker}
                  {!phone && <span className={`grid size-8 shrink-0 place-items-center rounded-xl ${human ? 'bg-primary text-primary-foreground' : reviewer ? 'bg-violet-500/12 text-violet-700 dark:text-violet-300' : jev ? 'bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300' : relatedRd ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300' : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'}`}>
                    {human ? <UserRound className="size-3.5" /> : jev ? <Sparkles className="size-3.5" /> : <Bot className="size-3.5" />}
                  </span>}
                  <div className={`min-w-0 max-w-[86%] ${human ? 'text-right' : ''}`}>
                    <div className={`flex items-center gap-2 ${human ? 'justify-end' : ''}`}>
                      <span className="text-[10px] font-semibold">
                        {t(authorLabel[item.author])}
                        {item.sourceRequirementId ? ` · REQ-${shortId(item.sourceRequirementId)}` : ''}
                      </span>
                      <span className="text-[9px] text-muted-foreground">{formatTime(item.createdAt, locale)}</span>
                    </div>
                    <div className={`mt-1.5 rounded-2xl px-3.5 py-2.5 text-left text-xs leading-5 break-words shadow-[0_1px_2px_oklch(0.18_0.02_255/0.04)] ${human ? 'rounded-tr-md bg-primary text-primary-foreground' : reviewer ? 'rounded-tl-md border border-violet-500/15 bg-violet-500/7' : jev ? 'rounded-tl-md border border-fuchsia-500/15 bg-fuchsia-500/7' : 'rounded-tl-md border border-border/80 bg-card'}`}>
                      {item.body ? <MarkdownBody body={item.body} inverted={human} /> : null}
                      {attachments.length > 0 ? <div className={item.body ? 'mt-2.5' : ''}><MessageAttachments attachments={attachments} apiUrl={apiUrl} /></div> : null}
                    </div>
                  </div>
                </article>
              );
            })}
            </div>

            {phone && requirement.status === 'waiting_confirmation' && (
              <div className="mt-4 space-y-2">
                {requirement.session.lastError && <p className="text-sm wrap-anywhere text-destructive">{requirement.session.lastError}</p>}
                <AlertDialog>
                  <AlertDialogTrigger render={<Button variant="outline" disabled={busy || offline} />}>
                    <Check />{t('Complete')}
                  </AlertDialogTrigger>
                  <AlertDialogContent data-phone-form>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('Confirm completion?')}</AlertDialogTitle>
                      <AlertDialogDescription className="wrap-anywhere">{requirement.title}</AlertDialogDescription>
                      {error && <p role="alert" className="text-sm wrap-anywhere text-destructive">{error}</p>}
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
                      <AlertDialogAction disabled={busy || offline} onClick={() => void onConfirm().catch(() => undefined)}>
                        {t('Complete')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            )}
            {phone && requirement.status === 'todo' && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" disabled={busy || offline} onClick={() => void onStart().catch(() => undefined)}>
                  <Play />{t('Start without additional instructions')}
                </Button>
                <DeleteRequirementDialog requirement={requirement} busy={busy || offline} onDelete={onDelete} />
              </div>
            )}
            {requirement.session.state === 'running' ? (
              <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-emerald-500/12 text-emerald-600"><Bot className="size-3.5" /></span>
                <span className="flex min-w-0 flex-1 items-center gap-2"><LoaderCircle className="size-3.5 shrink-0 animate-spin" />{t('RD Agent is working. Reply to steer it.')}</span>
                {activeRdRun && messagesReady ? (
                  <Button type="button" variant="ghost" size="xs" className="shrink-0 text-amber-700 dark:text-amber-300" disabled={busy || offline} onClick={() => void onStop().catch(() => undefined)}>
                    <Square data-icon="inline-start" />{t('Stop Run')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            </section>
              </>
            )}
          </div>
        </ScrollArea>

        {detailMode === 'conversation' ? (
          <RequirementComposer
            phone={phone}
            offline={offline}
            apiUrl={apiUrl}
            requirement={requirement}
            agentTimers={agentTimers}
            busy={busy}
            inputRef={messageInputRef}
            standalone={standalone}
            onStart={onStart}
            onReply={onReply}
            onDelete={onDelete}
            onConfirm={onConfirm}
            onCreateAgentTimer={onCreateAgentTimer}
            onCancelAgentTimer={onCancelAgentTimer}
            onSent={scrollToLatest}
          />
        ) : null}
    </>
  );

  // Keep the sheet behind Safari's translucent controls when the keyboard shrinks the visible area.
  const content = phone ? (
    <div data-phone-viewport className="absolute inset-x-0 top-0 flex h-dvh flex-col">{body}</div>
  ) : body;

  if (standalone) {
    return <section data-phone-detail={phone || undefined} className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col bg-background text-sm">{content}</section>;
  }

  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent
        className={phone ? 'data-[side=right]:w-full! data-[side=right]:max-w-none! gap-0' : 'data-[side=right]:w-full! data-[side=right]:max-w-none! gap-0 sm:data-[side=right]:w-[min(820px,calc(100vw-48px))]!'}
        side="right"
        data-phone-detail={phone || undefined}
        showCloseButton={!phone}
        initialFocus={phone ? false : detailMode === 'conversation' && requirement.status === 'todo' ? messageInputRef : true}
      >
        {content}
        {!phone && conversationLink}
      </SheetContent>
    </Sheet>
  );
}

function Dashboard() {
  const phone = usePhoneLayout();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const phoneSearchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (searchOpen) phoneSearchInput.current?.focus();
  }, [searchOpen]);
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const [selectedView, setView] = useState<DashboardView>('requirements');
  const view = !phone && selectedView === 'inbox' ? 'requirements' : selectedView;
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [apiUrl, setApiUrl] = useState(DEFAULT_AGENT_MANAGER_URL);
  const [apiUrlReady, setApiUrlReady] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [workspace, setWorkspace] = useState<WorkspaceDto | null>(null);
  const [configuration, setConfiguration] = useState<AgentManagerConfigurationSnapshot | null>(null);
  const [modelCatalog, setModelCatalog] = useState<AgentModelCatalogDto | null>(null);
  const [requirements, setRequirements] = useState<RequirementDto[]>([]);
  const [sandboxes, setSandboxes] = useState<SandboxDto[]>([]);
  const [creatingSandbox, setCreatingSandbox] = useState(false);
  const [createPathOpen, setCreatePathOpen] = useState(false);
  const [createPathError, setCreatePathError] = useState<string | null>(null);
  const [createPathKind, setCreatePathKind] = useState<'local' | 'e2b'>('local');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [workspaceDialogMode, setWorkspaceDialogMode] = useState<'details' | 'edit' | 'delete'>('details');
  const [editedWorkspaceDomain, setEditedWorkspaceDomain] = useState('');
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [workspaceDialogError, setWorkspaceDialogError] = useState<string | null>(null);
  const [busySandboxId, setBusySandboxId] = useState<string | null>(null);
  const [runs, setRuns] = useState<AgentRunDto[]>([]);
  const [agentTraces, setAgentTraces] = useState<Record<string, AgentTraceEventDto[] | undefined>>({});
  const [loadedTraceRequirementIds, setLoadedTraceRequirementIds] = useState<Set<string>>(() => new Set());
  const [pullRequests, setPullRequestsState] = useState<PullRequestDto[]>([]);
  const [reviewRequests, setReviewRequestsState] = useState<ReviewRequestDto[]>([]);
  const [conversation, setConversation] = useState<{
    requirementId: string | null;
    items: RequirementMessageDto[];
  }>({ requirementId: null, items: [] });
  const [expiredAttachmentCutoffs, setExpiredAttachmentCutoffs] = useState<Record<string, string>>({});
  const [loadedConversationRequirementId, setLoadedConversationRequirementId] = useState<string | null>(null);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [olderMessagesLoading, setOlderMessagesLoading] = useState(false);
  const [agentTimers, setAgentTimers] = useState<AgentTimerDto[]>([]);
  const [messageLoading, setMessageLoading] = useState(false);
  const [messageRetry, setMessageRetry] = useState(0);
  const [streamRetry, setStreamRetry] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [standaloneId, setStandaloneId] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<RequirementDetailMode>('conversation');
  const selectedIdRef = useRef<string | null>(null);
  const conversationRef = useRef(conversation);
  const conversationRefreshRef = useRef(new ConversationRefreshCursor());
  const detailModeRef = useRef<RequirementDetailMode>('conversation');
  const pendingRefreshTargetsRef = useRef<DashboardRefreshTarget[]>([]);
  const refreshTimerRef = useRef<number | null>(null);
  const eventRevisionRef = useRef(0);
  const removedRequirementIdsRef = useRef(new Set<string>());
  const unregisteredPullRequestIdsRef = useRef(new Set<string>());
  // Filter every update, including list requests started before an unregister event.
  const setPullRequests = useCallback((update: (current: PullRequestDto[]) => PullRequestDto[]) => {
    setPullRequestsState((current) => update(current)
      .filter((pullRequest) => !unregisteredPullRequestIdsRef.current.has(pullRequest.id)));
  }, []);
  const setReviewRequests = useCallback((update: (current: ReviewRequestDto[]) => ReviewRequestDto[]) => {
    setReviewRequestsState((current) => update(current)
      .filter((review) => !unregisteredPullRequestIdsRef.current.has(review.pullRequestId)));
  }, []);
  const navigation = usePhoneNavigation(phone && apiUrlReady ? apiUrl : null, view);
  const [desktopQuery, setQuery] = useState('');
  const query = phone ? navigation.filters.query : desktopQuery;
  const [searchResponse, setSearchResponse] = useState<{ query: string; items: SearchResultDto[] }>({ query: '', items: [] });
  const [searchRevision, setSearchRevision] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [desktopProvider, setProvider] = useState<'all' | AgentProvider>('all');
  const provider = phone ? navigation.filters.provider : desktopProvider;
  const [desktopRange, setDesktopRange] = useState<TimeRange>('7d');
  const timeRange = phone ? navigation.filters.range : desktopRange;
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [interruptingRequirementIds, setInterruptingRequirementIds] = useState<Set<string>>(() => new Set());
  const [busyPullRequestId, setBusyPullRequestId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [syncWarning, setSyncWarning] = useState<TranslationKey | null>(null);
  const [filterReferenceTime, setFilterReferenceTime] = useState(0);

  const client = useMemo(() => new AgentManagerClient(apiUrl), [apiUrl]);
  const previews = useMemo(() => new PhonePreviews(client), [client]);
  const { inbox, unread } = usePhoneInbox(phone && apiUrlReady, client);
  const selectedRequirement = requirements.find((item) => item.id === selectedId) ?? null;
  const hasSelectedRequirement = selectedRequirement !== null;

  const openRequirementDetail = useCallback((
    requirementId: string,
    sourceView: RequirementDetailSourceView = 'requirements',
  ) => {
    const nextDetailMode = requirementDetailModeForView(sourceView);
    const resetConversation = shouldResetConversationOnOpen(
      selectedIdRef.current, detailModeRef.current, requirementId, nextDetailMode,
    );
    detailModeRef.current = nextDetailMode;
    setDetailMode(nextDetailMode);
    if (resetConversation) {
      conversationRefreshRef.current.reset(requirementId);
      setLoadedConversationRequirementId(null);
      setConversation({ requirementId, items: [] });
      setHasOlderMessages(false);
    }
    selectedIdRef.current = requirementId;
    setSelectedId(requirementId);
  }, []);
  const {
    availability: notificationAvailability,
    enabled: notificationsEnabled,
    busy: notificationBusy,
    requestPermission: requestNotificationPermission,
    setPreference: setNotificationPreference,
    toggle: toggleNotifications,
    notifyForEvent,
  } = useDesktopNotifications(t, openRequirementDetail);

  const loadRequirementAgentTrace = useCallback(async (requirementId: string) => {
    const items = await client.listRequirementAgentTrace(requirementId);
    setAgentTraces((current) => {
      const next = { ...current };
      for (const item of items) {
        next[item.runId] = mergeAgentTrace(next[item.runId] ?? [], [item]);
      }
      return next;
    });
    setLoadedTraceRequirementIds((current) => {
      const next = new Set(current);
      next.add(requirementId);
      return next;
    });
  }, [client]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    conversationRef.current = conversation;
    const last = conversation.items.at(-1);
    if (phone && last && last.requirementId === conversation.requirementId) previews.record(last);
  }, [conversation, phone, previews]);

  useEffect(() => {
    detailModeRef.current = detailMode;
  }, [detailMode]);

  const markSynced = useCallback(() => {
    const syncedAt = new Date();
    setLastSynced(syncedAt);
    setFilterReferenceTime(syncedAt.getTime());
  }, []);

  const removeRequirementState = useCallback((requirementIds: readonly string[]) => {
    if (requirementIds.length === 0) return;
    const removed = new Set(requirementIds);
    for (const requirementId of requirementIds) removedRequirementIdsRef.current.add(requirementId);
    setRequirements((current) => current.filter((item) => !removed.has(item.id)));
    setRuns((current) => current.filter((run) => !removed.has(run.requirementId)));
    setPullRequests((current) => current.filter((pullRequest) => !removed.has(pullRequest.requirementId)));
    setAgentTimers((current) => current.filter((timer) => !removed.has(timer.requirementId)));
    setConversation((current) => current.requirementId && removed.has(current.requirementId)
      ? { requirementId: null, items: [] }
      : current);
    setInterruptingRequirementIds((current) => {
      const next = new Set(current);
      for (const requirementId of requirementIds) next.delete(requirementId);
      return next;
    });
    if (selectedIdRef.current && removed.has(selectedIdRef.current)) setSelectedId(null);
  }, [setPullRequests]);

  const reload = useCallback(async (showLoading = false) => {
    const eventRevision = eventRevisionRef.current;
    const batch = refreshBatch(phone);
    if (showLoading) setLoading(true);
    try {
      const [nextWorkspace, nextConfiguration, nextModelCatalog, nextRequirements, nextRuns, nextPullRequests, nextReviewRequests, nextAgentTimers, nextSandboxes] = await Promise.all([
        client.getWorkspace(),
        batch.secondary(client.getConfiguration()),
        batch.secondary(client.listAgentModels()),
        client.listRequirements(),
        batch.secondary(client.listRuns()),
        batch.secondary(client.listPullRequests()),
        batch.secondary(client.listReviewRequests()),
        batch.secondary(client.listAgentTimers(), 'Failed to load scheduled wake-ups'),
        batch.secondary(client.listSandboxes()),
      ]);
      setWorkspace(nextWorkspace);
      if (inbox) void inbox.reconcile(client, nextRequirements, message => previews.record(message));
      if (nextConfiguration) setConfiguration(nextConfiguration);
      if (nextModelCatalog) setModelCatalog(nextModelCatalog);
      if (nextSandboxes) setSandboxes(nextSandboxes);
      const receivedEventsDuringRequest = eventRevisionRef.current !== eventRevision;
      const removedRequirementIds = removedRequirementIdsRef.current;
      setRequirements((current) => {
        const snapshot = nextRequirements.filter(
          (item) => !removedRequirementIdsRef.current.has(item.id),
        );
        return receivedEventsDuringRequest
          ? mergeVersionedSnapshot(snapshot, current, upsertRequirement)
          : snapshot;
      });
      if (nextRuns) setRuns((current) => {
        const snapshot = nextRuns.filter(
          (run) => !removedRequirementIdsRef.current.has(run.requirementId),
        );
        return receivedEventsDuringRequest
          ? mergeVersionedSnapshot(snapshot, current, upsertRun)
            .filter((run) => !removedRequirementIds.has(run.requirementId))
          : snapshot;
      });
      if (nextPullRequests) setPullRequests((current) => {
        const snapshot = nextPullRequests.filter(
          (pullRequest) => !removedRequirementIdsRef.current.has(pullRequest.requirementId),
        );
        return receivedEventsDuringRequest
          ? mergeVersionedSnapshot(snapshot, current, upsertPullRequest)
            .filter((pullRequest) => !removedRequirementIds.has(pullRequest.requirementId))
          : snapshot;
      });
      if (nextReviewRequests) setReviewRequests((current) => receivedEventsDuringRequest
        ? mergeVersionedSnapshot(nextReviewRequests, current, upsertReviewRequest)
        : nextReviewRequests);
      if (nextAgentTimers) setAgentTimers((current) => {
        const snapshot = nextAgentTimers.filter(
          (agentTimer) => !removedRequirementIdsRef.current.has(agentTimer.requirementId),
        );
        return receivedEventsDuringRequest
          ? mergeVersionedSnapshot(snapshot, current, upsertAgentTimer)
            .filter((agentTimer) => !removedRequirementIds.has(agentTimer.requirementId))
          : snapshot;
      });
      if (phone) setSyncWarning(batch.warning);
      else setConnection('online');
      setError(null);
      markSynced();
    } catch (caught) {
      if (!phone || (caught instanceof AgentManagerApiError && !caught.status)) setConnection('offline');
      setError(caught instanceof Error ? caught.message : t('Unable to connect to Agent Manager'));
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [client, inbox, markSynced, phone, previews, setPullRequests, setReviewRequests, t]);

  const refreshTargets = useCallback(async (targets: readonly DashboardRefreshTarget[], recovering = false) => {
    if (targets.some((target) => target.scope === 'workspace')) {
      await reload(false);
      return;
    }
    const batch = refreshBatch(phone);
    try {
      await Promise.all(targets.map(async (target) => {
        const refreshRevision = eventRevisionRef.current;
        switch (target.scope) {
          case 'workspace':
            return;
          case 'requirements': {
            const items = await client.listRequirements();
            setRequirements(() => items.filter(
              (requirement) => !removedRequirementIdsRef.current.has(requirement.id),
            ));
            return;
          }
          case 'requirement': {
            try {
              const [requirement, requirementRuns] = await Promise.all([
                client.getRequirement(target.requirementId),
                target.includeRuns ? batch.secondary(client.listRuns(target.requirementId)) : Promise.resolve(null),
              ]);
              setRequirements((current) => applyRequirementScopedUpdate(
                current,
                target.requirementId,
                removedRequirementIdsRef.current,
                (acceptedCurrent) => {
                  const existing = acceptedCurrent.find((item) => item.id === target.requirementId);
                  const accepted = existing && eventRevisionRef.current !== refreshRevision
                    ? upsertRequirement([requirement], existing)[0] ?? requirement
                    : requirement;
                  return upsertRequirement(acceptedCurrent, accepted);
                },
              ));
              if (requirementRuns) {
                setRuns((current) => applyRequirementScopedUpdate(
                  current,
                  target.requirementId,
                  removedRequirementIdsRef.current,
                  (acceptedCurrent) => {
                    const accepted = eventRevisionRef.current !== refreshRevision
                      ? acceptedCurrent.filter((run) => run.requirementId === target.requirementId)
                        .reduce((merged, run) => upsertRun(merged, run), requirementRuns)
                      : requirementRuns;
                    return replaceRequirementRuns(acceptedCurrent, target.requirementId, accepted);
                  },
                ));
              }
            } catch (caught) {
              if (!(caught instanceof AgentManagerApiError) || caught.status !== 404) throw caught;
              removeRequirementState([target.requirementId]);
            }
            return;
          }
          case 'messages':
            if (selectedIdRef.current === target.requirementId
              && detailModeRef.current === 'conversation'
              && !removedRequirementIdsRef.current.has(target.requirementId)) {
              let after = conversationRefreshRef.current.request(target.requirementId);
              if (after === null) return;
              let hasMore = true;
              while (hasMore && selectedIdRef.current === target.requirementId) {
                const page = await client.listMessagePage(target.requirementId, { after });
                if (selectedIdRef.current !== target.requirementId || page.items.length === 0) break;
                inbox?.receive(target.requirementId, page.items, true);
                setConversation((current) => applyRequirementScopedUpdate(
                  current,
                  target.requirementId,
                  removedRequirementIdsRef.current,
                  (acceptedCurrent) => mergeConversationSnapshot(
                    acceptedCurrent,
                    target.requirementId,
                    page.items,
                  ),
                ));
                after = conversationRefreshRef.current.confirmPage(target.requirementId, page.items) ?? after;
                hasMore = page.hasMore;
              }
            }
            return;
          case 'pull_requests': {
            const items = await batch.secondary(client.listPullRequests(target.requirementId));
            if (!items) return;
            setPullRequests((current) => applyRequirementScopedUpdate(
              current,
              target.requirementId,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => {
                const accepted = eventRevisionRef.current !== refreshRevision
                  ? acceptedCurrent.filter((pullRequest) => pullRequest.requirementId === target.requirementId)
                    .reduce((merged, pullRequest) => upsertPullRequest(merged, pullRequest), items)
                  : items;
                return replaceRequirementPullRequests(acceptedCurrent, target.requirementId, accepted);
              },
            ));
            return;
          }
          case 'review_requests': {
            const items = await batch.secondary(client.listReviewRequests(target.pullRequestId));
            if (!items) return;
            if (target.pullRequestId) {
              setReviewRequests((current) => {
                const update = (acceptedCurrent: ReviewRequestDto[]) => {
                  const accepted = eventRevisionRef.current !== refreshRevision
                    ? acceptedCurrent.filter((review) => review.pullRequestId === target.pullRequestId)
                      .reduce((merged, review) => upsertReviewRequest(merged, review), items)
                    : items;
                  return replacePullRequestReviews(acceptedCurrent, target.pullRequestId!, accepted);
                };
                return target.requirementId
                  ? applyRequirementScopedUpdate(
                      current,
                      target.requirementId,
                      removedRequirementIdsRef.current,
                      update,
                    )
                  : update(current);
              });
            } else {
              setReviewRequests((current) => {
                const update = (acceptedCurrent: ReviewRequestDto[]) => eventRevisionRef.current !== refreshRevision
                  ? acceptedCurrent.reduce((merged, review) => upsertReviewRequest(merged, review), items)
                  : items;
                return target.requirementId
                  ? applyRequirementScopedUpdate(
                      current,
                      target.requirementId,
                      removedRequirementIdsRef.current,
                      update,
                    )
                  : update(current);
              });
            }
            return;
          }
          case 'timers': {
            const items = await batch.secondary(client.listAgentTimers(target.requirementId), 'Failed to load scheduled wake-ups');
            if (!items) return;
            setAgentTimers((current) => applyRequirementScopedUpdate(
              current,
              target.requirementId,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => {
                const accepted = eventRevisionRef.current !== refreshRevision
                  ? acceptedCurrent.filter((timer) => timer.requirementId === target.requirementId)
                    .reduce((merged, timer) => upsertAgentTimer(merged, timer), items)
                  : items;
                return replaceRequirementTimers(acceptedCurrent, target.requirementId, accepted);
              },
            ));
            return;
          }
          case 'configuration':
            setConfiguration(await client.getConfiguration());
            return;
          case 'models':
            setModelCatalog(await client.listAgentModels());
        }
      }));
      if (!phone) setConnection('online');
      else if (recovering || batch.warning) setSyncWarning(batch.warning);
      setError(null);
      markSynced();
    } catch (caught) {
      if (!phone || (caught instanceof AgentManagerApiError && !caught.status)) setConnection('offline');
      setError(caught instanceof Error ? caught.message : t('Unable to connect to Agent Manager'));
    }
  }, [client, inbox, markSynced, phone, reload, removeRequirementState, setPullRequests, setReviewRequests, t]);

  const enqueueRefreshTargets = useCallback((targets: readonly DashboardRefreshTarget[]) => {
    if (targets.length === 0) return;
    pendingRefreshTargetsRef.current = mergeRefreshTargets(pendingRefreshTargetsRef.current, targets);
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      const pending = pendingRefreshTargetsRef.current;
      pendingRefreshTargetsRef.current = [];
      void refreshTargets(pending);
    }, 50);
  }, [refreshTargets]);

  const applyManagerEvent = useCallback((event: ManagerEventDto) => {
    eventRevisionRef.current += 1;
    notifyForEvent(event);
    const payload = event.payload;
    if (event.type === 'attachments.purged' && typeof payload.createdBefore === 'string'
      && Array.isArray(payload.requirementIds)) {
      const cutoff = payload.createdBefore;
      setExpiredAttachmentCutoffs((current) => {
        const next = { ...current };
        for (const id of payload.requirementIds ?? []) {
          if (typeof id === 'string' && (!next[id] || next[id] < cutoff)) next[id] = cutoff;
        }
        return next;
      });
    }
    const removesRequirement = event.type === 'requirement.deleted'
      || event.type === 'requirements.purged';
    if (event.type === 'requirement.deleted' && event.requirementId) {
      removeRequirementState([event.requirementId]);
    } else if (event.type === 'requirements.purged' && Array.isArray(payload.requirementIds)) {
      removeRequirementState(payload.requirementIds);
    } else if (payload.requirement
      && (!event.requirementId || payload.requirement.id === event.requirementId)
      && !removedRequirementIdsRef.current.has(payload.requirement.id)) {
      setRequirements((current) => upsertRequirement(current, payload.requirement!));
    }

    if (event.type === 'pull_request.unregistered' && typeof payload.pullRequestId === 'string') {
      unregisteredPullRequestIdsRef.current.add(payload.pullRequestId);
      setPullRequests((current) => current.filter((pullRequest) => pullRequest.id !== payload.pullRequestId));
      setReviewRequests((current) => current.filter((review) => review.pullRequestId !== payload.pullRequestId));
    }

    if (!removesRequirement
      && payload.run
      && (!event.requirementId || payload.run.requirementId === event.requirementId)
      && !removedRequirementIdsRef.current.has(payload.run.requirementId)) {
      setRuns((current) => upsertRun(current, payload.run!));
    }
    if (!removesRequirement
      && event.type === 'run.trace.appended'
      && payload.trace
      && payload.trace.runId === event.runId
      && event.requirementId
      && !removedRequirementIdsRef.current.has(event.requirementId)) {
      setAgentTraces((current) => ({
        ...current,
        [payload.trace!.runId]: mergeAgentTrace(current[payload.trace!.runId] ?? [], [payload.trace!]),
      }));
    }
    if (!removesRequirement
      && payload.pullRequest
      && (!event.requirementId || payload.pullRequest.requirementId === event.requirementId)
      && !removedRequirementIdsRef.current.has(payload.pullRequest.requirementId)) {
      setPullRequests((current) => upsertPullRequest(current, payload.pullRequest!));
    }
    if (!removesRequirement
      && payload.reviewRequest
      && payload.pullRequest?.id === payload.reviewRequest.pullRequestId
      && (!event.requirementId || payload.pullRequest.requirementId === event.requirementId)
      && !removedRequirementIdsRef.current.has(payload.pullRequest.requirementId)) {
      setReviewRequests((current) => upsertReviewRequest(current, payload.reviewRequest!));
    }
    if (!removesRequirement
      && payload.timer
      && (!event.requirementId || payload.timer.requirementId === event.requirementId)
      && !removedRequirementIdsRef.current.has(payload.timer.requirementId)) {
      setAgentTimers((current) => upsertAgentTimer(current, payload.timer!));
    }
    if (!removesRequirement
      && payload.timers
      && event.requirementId
      && !removedRequirementIdsRef.current.has(event.requirementId)) {
      setAgentTimers((current) => replaceRequirementTimers(current, event.requirementId!, payload.timers!));
    }
    if (!removesRequirement
      && payload.message
      && payload.message.requirementId === event.requirementId
      && !removedRequirementIdsRef.current.has(event.requirementId)) {
      if (phone) previews.record(payload.message);
      inbox?.receive(event.requirementId, [payload.message], true);
      if (event.requirementId === selectedIdRef.current && detailModeRef.current === 'conversation') {
        setConversation((current) => mergeSelectedConversationMessage(
          current,
          selectedIdRef.current,
          payload.message!,
        ));
      }
    }
    if (payload.configuration) setConfiguration(payload.configuration);
    if (payload.modelCatalog) setModelCatalog(payload.modelCatalog);
    if (event.requirementId
      && event.payload.role === 'rd'
      && ['run.succeeded', 'run.failed', 'run.timed_out', 'run.cancelled'].includes(event.type)) {
      setInterruptingRequirementIds((current) => {
        if (!current.has(event.requirementId!)) return current;
        const next = new Set(current);
        next.delete(event.requirementId!);
        return next;
      });
    }

    if (managerEventInvalidatesSearch(event)) setSearchRevision((value) => value + 1);
    enqueueRefreshTargets(refreshTargetsForManagerEvent(event));
    setConnection('online');
    setError(null);
    markSynced();
  }, [enqueueRefreshTargets, inbox, markSynced, notifyForEvent, phone, previews, removeRequirementState, setPullRequests, setReviewRequests]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const conversationId = params.get('conversation')?.trim();
      const requestedManager = conversationId ? params.get('manager') : null;
      const saved = window.localStorage.getItem('code-factory.agent-manager-url');
      const defaultUrl = defaultManagerUrlForLocation(window.location);
      try {
        setApiUrl(normalizeManagerUrl(requestedManager || saved || defaultUrl));
      } catch {
        if (saved && !requestedManager) {
          window.localStorage.removeItem('code-factory.agent-manager-url');
        }
        setApiUrl(normalizeManagerUrl(defaultUrl));
      }
      if (conversationId) {
        setStandaloneId(conversationId);
        openRequirementDetail(conversationId);
      } else {
        const state = window.history.state;
        if (typeof state?.phoneRequirement === 'string') {
          openRequirementDetail(state.phoneRequirement, state.phoneMode === 'trace' ? 'sessions' : 'requirements');
        }
      }
      setApiUrlReady(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openRequirementDetail]);

  useEffect(() => {
    if (!standaloneId || !selectedId || !apiUrlReady) return;
    const url = new URL(window.location.href);
    url.searchParams.set('conversation', selectedId);
    url.searchParams.set('manager', apiUrl);
    window.history.replaceState(null, '', url);
  }, [apiUrl, apiUrlReady, selectedId, standaloneId]);

  // A phone sheet is a navigation step. Keep the underlying list and its scroll position mounted.
  useEffect(() => {
    if (!phone || standaloneId || !apiUrlReady) return;
    const state = window.history.state;
    if (selectedId && hasSelectedRequirement) {
      const entry = { ...state, phoneRequirement: selectedId, phoneMode: detailMode };
      if (!state?.phoneRequirement) window.history.pushState(entry, '');
      else window.history.replaceState(entry, '');
    } else if (state?.phoneRequirement && !loading) {
      window.history.back();
    }
  }, [phone, standaloneId, apiUrlReady, selectedId, detailMode, hasSelectedRequirement, loading]);

  useEffect(() => {
    if (!phone || standaloneId) return;
    const restore = (event: PopStateEvent) => {
      const id: unknown = event.state?.phoneRequirement;
      if (typeof id === 'string') openRequirementDetail(id, event.state.phoneMode === 'trace' ? 'sessions' : 'requirements');
      else setSelectedId(null);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [phone, standaloneId, openRequirementDetail]);

  useEffect(() => {
    const advanceFilterClock = () => setFilterReferenceTime(Date.now());
    const timer = window.setInterval(advanceFilterClock, filterClockIntervalMilliseconds);
    window.addEventListener('focus', advanceFilterClock);
    document.addEventListener('visibilitychange', advanceFilterClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', advanceFilterClock);
      document.removeEventListener('visibilitychange', advanceFilterClock);
    };
  }, []);

  // Prioritize the open conversation on resume. Catch up the other tasks once
  // the user returns to the dashboard, even if the stream missed their events.
  const refreshInboxOnReturn = useRef(false);
  useEffect(() => {
    if (!inbox || selectedId || !refreshInboxOnReturn.current) return;
    refreshInboxOnReturn.current = false;
    void reload(false);
  }, [inbox, reload, selectedId]);

  const syncPhone = useCallback(() => {
    if (!phone || !apiUrlReady) return;
    if (!selectedId || !hasSelectedRequirement) {
      void reload(false);
      return;
    }
    refreshInboxOnReturn.current = true;
    const targets: DashboardRefreshTarget[] = [
      { scope: 'requirement', requirementId: selectedId, includeRuns: true },
      { scope: 'pull_requests', requirementId: selectedId },
      { scope: 'timers', requirementId: selectedId },
    ];
    if (detailMode === 'trace') {
      void loadRequirementAgentTrace(selectedId).catch(() => setError(t('Failed to load Agent trace')));
    } else if (loadedConversationRequirementId === selectedId) {
      targets.push({ scope: 'messages', requirementId: selectedId });
    } else if (!messageLoading) {
      setMessageRetry(retry => retry + 1);
    }
    void refreshTargets(targets, true);
  }, [phone, apiUrlReady, selectedId, hasSelectedRequirement, reload, detailMode, loadRequirementAgentTrace,
    loadedConversationRequirementId, messageLoading, refreshTargets, t]);

  function recoverPhone() {
    if (connection !== 'online') setStreamRetry(retry => retry + 1);
    syncPhone();
  }

  const resume = useEffectEvent(recoverPhone);
  const catchUp = useEffectEvent(syncPhone);
  useEffect(() => {
    if (!phone || !apiUrlReady) return;
    const visible = () => { if (document.visibilityState === 'visible') resume(); };
    const offline = () => setConnection('offline');
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    window.addEventListener('offline', offline);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
      window.removeEventListener('offline', offline);
    };
  }, [phone, apiUrlReady]);

  useEffect(() => {
    if (!apiUrlReady) return;
    const timer = window.setTimeout(() => void reload(true), 0);
    return () => window.clearTimeout(timer);
  }, [apiUrlReady, reload]);

  useEffect(() => {
    if (!apiUrlReady) return;
    let interrupted = false;
    const disconnect = client.connectEvents({
      onOpen: () => {
        setConnection('online');
        if (interrupted) catchUp();
        interrupted = false;
      },
      onError: () => {
        interrupted = true;
        setConnection((current) => current === 'online' ? 'reconnecting' : 'offline');
      },
      onEvent: applyManagerEvent,
    });
    return () => {
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      pendingRefreshTargetsRef.current = [];
      disconnect();
    };
  }, [apiUrlReady, applyManagerEvent, client, streamRetry]);

  const hasPhoneHistory = useEffectEvent((id: string) => phone && loadedConversationRequirementId === id);
  useEffect(() => {
    if (!selectedId || detailMode !== 'conversation' || !hasSelectedRequirement) return;
    // Keep earlier pages and the confirmed cursor when returning from a phone trace.
    if (hasPhoneHistory(selectedId)) {
      enqueueRefreshTargets([{ scope: 'messages', requirementId: selectedId }]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setMessageLoading(true);
      const request = inbox ? loadPhoneConversation(client, selectedId, inbox, () => cancelled) : client.listMessagePage(selectedId);
      request
        .then((page) => {
          if (!cancelled && selectedIdRef.current === selectedId
            && detailModeRef.current === 'conversation'
            && !removedRequirementIdsRef.current.has(selectedId)) {
            setConversation((current) => applyRequirementScopedUpdate(
              current,
              selectedId,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => mergeConversationSnapshot(
                acceptedCurrent,
                selectedId,
                page.items,
              ),
            ));
            setHasOlderMessages(page.hasMore);
            const refreshAfterLoad = conversationRefreshRef.current.confirmInitialPage(selectedId, page.items);
            setLoadedConversationRequirementId(selectedId);
            if (refreshAfterLoad) enqueueRefreshTargets([{ scope: 'messages', requirementId: selectedId }]);
          }
        })
        .catch((caught: unknown) => { if (!cancelled) setError(caught instanceof Error ? caught.message : t('Failed to load messages')); })
        .finally(() => { if (!cancelled) setMessageLoading(false); });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [client, detailMode, enqueueRefreshTargets, hasSelectedRequirement, inbox, messageRetry, selectedId, t]);

  const loadOlderMessages = useCallback(async () => {
    const requirementId = selectedIdRef.current;
    const before = conversationRef.current.requirementId === requirementId
      ? conversationRef.current.items[0]?.sequence
      : undefined;
    if (!requirementId || before === undefined || olderMessagesLoading) return;
    setOlderMessagesLoading(true);
    try {
      const page = await client.listMessagePage(requirementId, { before });
      if (selectedIdRef.current !== requirementId) return;
      setConversation((current) => applyRequirementScopedUpdate(
        current,
        requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => mergeConversationSnapshot(acceptedCurrent, requirementId, page.items),
      ));
      setHasOlderMessages(page.hasMore);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Failed to load messages'));
    } finally {
      setOlderMessagesLoading(false);
    }
  }, [client, olderMessagesLoading, t]);

  useEffect(() => {
    const trimmed = query.trim();
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!trimmed || view === 'timers' || view === 'sandboxes' || view === 'usage') {
        setSearchResponse({ query: '', items: [] });
        setSearching(false);
        setSearchError(null);
        return;
      }
      setSearching(true);
      client.search(trimmed, 200)
        .then((items) => {
          if (!cancelled) {
            setSearchResponse({ query: trimmed, items });
            setSearchError(null);
          }
        })
        .catch((caught: unknown) => {
          if (!cancelled) setSearchError(caught instanceof Error ? caught.message : t('Search failed'));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, trimmed ? 200 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [client, query, searchRevision, t, view]);

  useEffect(() => {
    if (!standaloneId) return;
    const previousTitle = document.title;
    document.title = `${selectedRequirement?.title ?? t('Activity and conversation')} · Code Factory`;
    return () => { document.title = previousTitle; };
  }, [selectedRequirement?.title, standaloneId, t]);
  const selectedRuns = runs.filter((run) => run.requirementId === selectedId);
  const selectedPullRequests = pullRequests.filter((pullRequest) => pullRequest.requirementId === selectedId);
  const selectedMessages = useMemo(() => {
    if (conversation.requirementId !== selectedId) return [];
    const cutoff = selectedId ? expiredAttachmentCutoffs[selectedId] : undefined;
    return cutoff ? conversation.items.map((message) => ({
      ...message, attachments: message.attachments.filter((attachment) => attachment.createdAt > cutoff),
    })) : conversation.items;
  }, [conversation, selectedId, expiredAttachmentCutoffs]);
  const selectedMessageLoading = detailMode === 'conversation' && selectedId !== null
    && (messageLoading || conversation.requirementId !== selectedId);
  const normalizedQuery = query.trim();
  const searchResults = useMemo(
    () => searchResponse.query === normalizedQuery ? searchResponse.items : [],
    [normalizedQuery, searchResponse],
  );
  const matchingRequirementIds = useMemo(
    () => new Set(searchResults.map((result) => result.requirementId)),
    [searchResults],
  );
  const matchingPullRequestIds = useMemo(
    () => new Set(searchResults.filter((result) => result.kind === 'pull_request').map((result) => result.sourceId)),
    [searchResults],
  );
  const searchMatchByRequirement = useMemo(() => {
    const matches = new Map<string, SearchResultDto>();
    for (const result of searchResults) {
      if (!matches.has(result.requirementId)) matches.set(result.requirementId, result);
    }
    return matches;
  }, [searchResults]);

  const filteredRequirements = useMemo(() => {
    return requirements.filter((requirement) => {
      const matchesQuery = !normalizedQuery || matchingRequirementIds.has(requirement.id);
      return matchesQuery
        && (provider === 'all' || requirement.provider === provider)
        && isWithinTimeRange(requirement.createdAt, timeRange, filterReferenceTime);
    });
  }, [filterReferenceTime, matchingRequirementIds, normalizedQuery, provider, requirements, timeRange]);
  const filteredRequirementIds = useMemo(
    () => new Set(filteredRequirements.map((requirement) => requirement.id)),
    [filteredRequirements],
  );

  const filteredSessions = useMemo(() => {
    return requirements.filter((requirement) => {
      const matchesQuery = !normalizedQuery || matchingRequirementIds.has(requirement.id);
      return matchesQuery
        && (provider === 'all' || requirement.provider === provider)
        && isWithinTimeRange(requirement.session.createdAt, timeRange, filterReferenceTime);
    });
  }, [filterReferenceTime, matchingRequirementIds, normalizedQuery, provider, requirements, timeRange]);

  const filteredPullRequests = useMemo(() => {
    return pullRequests.filter((pullRequest) => {
      const matchesQuery = !normalizedQuery || matchingPullRequestIds.has(pullRequest.id);
      return matchesQuery && isWithinTimeRange(pullRequest.createdAt, timeRange, filterReferenceTime);
    });
  }, [filterReferenceTime, matchingPullRequestIds, normalizedQuery, pullRequests, timeRange]);

  const requirementsById = useMemo(
    () => new Map(requirements.map((requirement) => [requirement.id, requirement])),
    [requirements],
  );
  const workspaceRequirements = useMemo(
    () => summarizeWorkspaceRequirements(requirements),
    [requirements],
  );
  const filteredSandboxes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sandboxes.filter((sandbox) => `${sandbox.name} ${sandbox.cwd ?? ''} ${sandbox.providerSandboxId ?? ''}`.toLowerCase().includes(needle));
  }, [query, sandboxes]);
  const relationshipSummary = useMemo(
    () => summarizeRequirementRelations(requirements),
    [requirements],
  );

  const filteredAgentTimers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return agentTimers.filter((timer) => {
      const requirement = requirementsById.get(timer.requirementId);
      const matchesQuery = !needle || [
        timer.id,
        timer.description,
        timer.requirementId,
        requirement?.title ?? '',
        requirement?.description ?? '',
        requirement?.session.id ?? '',
      ].some((value) => value.toLowerCase().includes(needle));
      return matchesQuery
        && (provider === 'all' || requirement?.provider === provider)
        && isWithinTimeRange(
          timer.status === 'active' ? timer.nextFireAt ?? timer.createdAt : timer.updatedAt,
          timeRange,
          filterReferenceTime,
        );
    }).sort((left, right) => {
      if (left.status === 'active' && right.status === 'active') {
        return Date.parse(left.nextFireAt ?? '') - Date.parse(right.nextFireAt ?? '');
      }
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
  }, [agentTimers, filterReferenceTime, provider, query, requirementsById, timeRange]);

  function applyRequirementAction(result: RequirementActionAcceptedDto): void {
    if (result.requirement.id !== result.requirementId) return;
    setRequirements((current) => applyRequirementScopedUpdate(
      current,
      result.requirementId,
      removedRequirementIdsRef.current,
      (acceptedCurrent) => upsertRequirement(acceptedCurrent, result.requirement),
    ));
    if (result.run?.requirementId === result.requirementId) {
      setRuns((current) => applyRequirementScopedUpdate(
        current,
        result.requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => upsertRun(acceptedCurrent, result.run!),
      ));
    }
    if (result.message?.requirementId === result.requirementId
      && selectedIdRef.current === result.requirementId) {
      setConversation((current) => applyRequirementScopedUpdate(
        current,
        result.requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => mergeSelectedConversationMessage(
          acceptedCurrent,
          selectedIdRef.current,
          result.message!,
        ),
      ));
      setSearchRevision((value) => value + 1);
    }
  }

  async function runAction<T>(
    requirementId: string,
    action: () => Promise<T>,
    apply?: (result: T) => void,
  ): Promise<T> {
    setBusyId(requirementId);
    setError(null);
    try {
      const result = await action();
      apply?.(result);
      markSynced();
      return result;
    } catch (caught) {
      const prefix = caught instanceof AgentManagerApiError && caught.status === 409 ? t('This action conflicts with the current state. Refresh and try again.') : '';
      setError(prefix || (caught instanceof Error ? caught.message : t('Operation failed')));
      throw caught;
    } finally {
      setBusyId(null);
    }
  }

  async function requestReview(pullRequestId: string, configuration: AgentConfiguration): Promise<void> {
    setBusyPullRequestId(pullRequestId);
    setError(null);
    try {
      const result = await client.requestReview(pullRequestId, configuration);
      const owningRequirementId = pullRequests.find((item) => item.id === pullRequestId)?.requirementId;
      const reviewRequest = result.reviewRequest;
      const run = result.run;
      if (reviewRequest?.pullRequestId === pullRequestId) {
        setReviewRequests((current) => owningRequirementId
          ? applyRequirementScopedUpdate(
              current,
              owningRequirementId,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => upsertReviewRequest(acceptedCurrent, reviewRequest),
            )
          : upsertReviewRequest(current, reviewRequest));
      }
      if (run
        && run.id === reviewRequest?.runId
        && (!owningRequirementId || run.requirementId === owningRequirementId)) {
        setRuns((current) => owningRequirementId
          ? applyRequirementScopedUpdate(
              current,
              owningRequirementId,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => upsertRun(acceptedCurrent, run),
            )
          : upsertRun(current, run));
      }
      markSynced();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Failed to request a review'));
      throw caught;
    } finally {
      setBusyPullRequestId(null);
    }
  }

  async function createAgentTimer(
    input: { description: string; schedule: 'once' | 'recurring'; intervalSeconds: number },
  ): Promise<void> {
    if (!selectedId) return;
    await runAction(
      selectedId,
      () => client.createAgentTimer(selectedId, input),
      (timer) => setAgentTimers((current) => applyRequirementScopedUpdate(
        current,
        timer.requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => upsertAgentTimer(acceptedCurrent, timer),
      )),
    );
  }

  async function cancelAgentTimer(timerId: string): Promise<void> {
    if (!selectedId) return;
    await runAction(
      selectedId,
      () => client.cancelAgentTimer(selectedId, timerId),
      (timer) => setAgentTimers((current) => applyRequirementScopedUpdate(
        current,
        timer.requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => upsertAgentTimer(acceptedCurrent, timer),
      )),
    );
  }

  async function uploadMessageAttachments(requirementId: string, files: File[]): Promise<string[]> {
    const attachments = await Promise.all(files.map((file) => client.uploadMessageAttachment(requirementId, file)));
    return attachments.map((attachment) => attachment.id);
  }

  async function replyToRequirement(
    requirementId: string,
    message: string,
    attachments: File[],
  ): Promise<void> {
    setBusyId(requirementId);
    setError(null);
    try {
      const attachmentIds = await uploadMessageAttachments(requirementId, attachments);
      const result = await client.replyToRequirement(requirementId, message, attachmentIds);
      setRequirements((current) => applyRequirementScopedUpdate(
        current,
        requirementId,
        removedRequirementIdsRef.current,
        (acceptedCurrent) => upsertRequirement(acceptedCurrent, result.requirement),
      ));
      if (selectedIdRef.current === requirementId) {
        setConversation((current) => applyRequirementScopedUpdate(
          current,
          requirementId,
          removedRequirementIdsRef.current,
          (acceptedCurrent) => mergeSelectedConversationMessage(
            acceptedCurrent,
            selectedIdRef.current,
            result.message,
          ),
        ));
      }
      setSearchRevision((value) => value + 1);
      markSynced();
    } catch (caught) {
      const prefix = caught instanceof AgentManagerApiError && caught.status === 409 ? t('This action conflicts with the current state. Refresh and try again.') : '';
      setError(prefix || (caught instanceof Error ? caught.message : t('Operation failed')));
      throw caught;
    } finally {
      setBusyId(null);
    }
  }

  async function stopRequirement(requirementId: string): Promise<void> {
    setInterruptingRequirementIds((current) => new Set(current).add(requirementId));
    try {
      await runAction(requirementId, () => client.stopRequirement(requirementId));
    } catch (caught) {
      setInterruptingRequirementIds((current) => {
        const next = new Set(current);
        next.delete(requirementId);
        return next;
      });
      throw caught;
    }
  }

  async function createRequirement(input: { title: string; description: string } & AgentConfiguration) {
    setError(null);
    try {
      const created = await client.createRequirement(input);
      setRequirements((current) => upsertRequirement(current, created));
      setSearchRevision((value) => value + 1);
      markSynced();
      openRequirementDetail(created.id);
      setView('requirements');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Failed to create requirement'));
      throw caught;
    }
  }

  async function createSandbox(event: SyntheticEvent<HTMLFormElement, SubmitEvent>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const name = fields.get('name');
    if (typeof name !== 'string' || !name.trim()) return;
    if (creatingSandbox) return;
    setCreatingSandbox(true);
    setError(null);
    setCreatePathError(null);
    try {
      const value = (field: string) => {
        const entry = fields.get(field);
        return typeof entry === 'string' ? entry.trim() : '';
      };
      const environmentVariables = workspaceEnvironmentVariables(fields);
      const sandbox = createPathKind === 'local'
        ? await client.createLocalExecution({ name: name.trim(), cwd: value('cwd') })
        : await client.createSandbox({ name: name.trim(),
          apiKey: value('apiKey'),
          ...(value('domain') ? { domain: value('domain') } : {}),
          ...(Object.keys(environmentVariables).length ? { environmentVariables } : {}),
          ...(value('providerSandboxId') ? { providerSandboxId: value('providerSandboxId') } : {}),
          ...(value('template') ? { template: value('template') } : {}),
        });
      setSandboxes((current) => [...current, sandbox]);
      form.reset();
      setCreatePathOpen(false);
      setCreatePathKind('local');
    } catch (caught) {
      setCreatePathError(caught instanceof Error ? caught.message : t('Failed to create workspace'));
    } finally {
      setCreatingSandbox(false);
    }
  }

  async function saveWorkspace(event: SyntheticEvent<HTMLFormElement, SubmitEvent>): Promise<void> {
    event.preventDefault();
    if (!selectedWorkspace || savingWorkspace) return;
    const fields = new FormData(event.currentTarget);
    const value = (field: string) => {
      const entry = fields.get(field);
      return typeof entry === 'string' ? entry.trim() : '';
    };
    setSavingWorkspace(true);
    setWorkspaceDialogError(null);
    try {
      const environmentVariables = workspaceEnvironmentVariables(fields);
      const updated = await client.updateWorkspace(selectedWorkspace.id, {
        name: value('name'),
        ...(selectedWorkspace.kind === 'local' ? { cwd: value('cwd') } : {}),
        ...(selectedWorkspace.kind === 'e2b' ? {
          domain: value('domain'),
          ...(Object.keys(environmentVariables).length ? { environmentVariables } : {}),
          ...(value('apiKey') ? { apiKey: value('apiKey') } : {}),
        } : {}),
      });
      setSandboxes((current) => current.map((workspace) => workspace.id === updated.id ? updated : workspace));
      setWorkspaceDialogMode('details');
    } catch (caught) {
      setWorkspaceDialogError(caught instanceof Error ? caught.message : t('Failed to update workspace'));
    } finally {
      setSavingWorkspace(false);
    }
  }

  async function changeSandbox(id: string, action: 'health' | 'pause' | 'resume' | 'delete'): Promise<void> {
    setBusySandboxId(id);
    setWorkspaceDialogError(null);
    try {
      if (action === 'delete') {
        await client.deleteSandbox(id);
        setSandboxes((current) => current.filter((sandbox) => sandbox.id !== id));
        setSelectedWorkspaceId(null);
      } else {
        const sandbox = action === 'health' ? await client.checkSandboxHealth(id)
          : action === 'pause' ? await client.pauseSandbox(id) : await client.resumeSandbox(id);
        setSandboxes((current) => current.map((item) => item.id === id ? sandbox : item));
      }
    } catch (caught) {
      setWorkspaceDialogError(caught instanceof Error ? caught.message : t('Sandbox action failed'));
    } finally {
      setBusySandboxId(null);
    }
  }

  async function saveConfiguration(values: Partial<AgentManagerConfiguration>): Promise<void> {
    setError(null);
    try {
      const next = await client.updateConfiguration(values);
      setConfiguration(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('Failed to save configuration'));
      throw caught;
    }
  }

  function connect(url: string) {
    if (phone && url === apiUrl) {
      recoverPhone();
      return;
    }
    if (phone) {
      navigation.reset();
      setLastSynced(null);
      setSyncWarning(null);
      setConversation({ requirementId: null, items: [] });
      setLoadedConversationRequirementId(null);
      setLoadedTraceRequirementIds(new Set());
      setAgentTraces({});
    }
    window.localStorage.setItem('code-factory.agent-manager-url', url);
    setApiUrl(url);
    setApiUrlReady(true);
    setConnection('connecting');
    setError(null);
  }

  const cycleProvider = () => setProvider((current) => current === 'all' ? 'codex' : current === 'codex' ? 'claude-code' : current === 'claude-code' ? 'native-agent' : 'all');
  const activeSessions = requirements.filter((item) => item.session.state === 'running').length;
  const waitingHumans = requirements.filter((item) => item.session.state === 'waiting_human').length;
  const failures = requirements.filter((item) => item.session.state === 'failed').length;
  const activeTimers = agentTimers.filter((item) => item.status === 'active');
  const oneTimeTimers = activeTimers.filter((item) => item.schedule === 'once').length;
  const recurringTimers = activeTimers.filter((item) => item.schedule === 'recurring').length;
  const runningWorkspaces = sandboxes.filter((sandbox) => (workspaceRequirements.get(sandbox.id)?.doing ?? 0) > 0).length;
  const idleWorkspaces = sandboxes.length - runningWorkspaces;
  const selectedWorkspace = sandboxes.find((sandbox) => sandbox.id === selectedWorkspaceId);
  const selectedWorkspaceStatus: TranslationKey = selectedWorkspace?.status === 'running' ? 'Running'
    : selectedWorkspace?.status === 'paused' ? 'Paused' : selectedWorkspace?.status === 'terminated' ? 'Terminated'
    : selectedWorkspace?.status === 'unreachable' ? 'Unreachable' : 'Unknown';
  const workspaceLabel = workspace?.root ?? t('Workspace not connected');
  const workspaceName = workspace?.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspaceLabel;
  const viewTitle: TranslationKey = view === 'inbox' ? 'Inbox' : view === 'requirements'
    ? (locale === 'en' ? 'Requirements' : 'Requirement workflow')
    : view === 'relationships' ? 'Requirement tree'
    : view === 'pull_requests' ? 'Pull Requests' : view === 'sessions' ? 'RD Agent Sessions' : view === 'sandboxes' ? 'Workspaces' : 'Scheduled wake-ups';
  const searchLabel: TranslationKey = view === 'sandboxes'
    ? 'Search workspaces'
    : view === 'timers'
    ? 'Search timers or Requirements'
    : 'Search requirements, IDs, conversations, or PR URLs';
  const boardLabel: TranslationKey = view === 'inbox' ? 'Inbox' : view === 'requirements'
    ? 'Requirement board'
    : view === 'relationships' ? 'Requirement relationship tree'
    : view === 'pull_requests' ? 'Pull Request board' : view === 'sessions' ? 'Agent Session board' : view === 'sandboxes' ? 'Workspace board' : 'Timer board';
  const notificationButtonLabel: TranslationKey = notificationAvailability === 'insecure'
    ? 'Desktop notifications require HTTPS or localhost'
    : notificationAvailability === 'unsupported'
      ? 'This browser does not support desktop notifications'
      : notificationAvailability === 'blocked'
        ? 'Allow notifications for this site in browser settings'
        : notificationAvailability === 'prompt'
          ? 'Allow browser notifications'
          : notificationsEnabled
            ? 'Turn off desktop notifications'
            : 'Turn on desktop notifications';

  const phoneBoard = phone && !standaloneId;
  const inboxGroups = useMemo(() => phoneBoard ? groupInbox(requirements, unread) : null, [phoneBoard, requirements, unread]);
  const activeInbox = view === 'inbox' && inboxGroups
    ? normalizedQuery || provider !== 'all' ? groupInbox(filteredRequirements, unread) : inboxGroups
    : null;
  const queue = activeInbox?.[navigation.filters.inbox] ?? [];
  const currentIndex = queue.findIndex(item => item.id === selectedId);
  const nextItem = queue[currentIndex + 1] ?? queue[0];
  const syncTime = phone && lastSynced ? t('Last synced {time}', {
    time: lastSynced.toLocaleTimeString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
  }) : null;
  const phoneSearch = phoneBoard && view !== 'usage' && (searchOpen || !!query);
  const showPhoneProvider = view !== 'pull_requests' && view !== 'sandboxes' && (phoneSearch || provider !== 'all');
  const showPhoneRange = view !== 'inbox' && view !== 'sandboxes'
    && (phoneSearch || (view !== 'requirements' && timeRange !== 'all'));
  const boardRangeLabel = phoneBoard && view === 'requirements' && !phoneSearch
    ? timeRangeOptions.find(option => option.value === timeRange)?.label : null;
  const tools = (
    <>
      {!standaloneId ? <Button
        variant={notificationsEnabled && notificationAvailability === 'ready' ? 'secondary' : 'outline'}
        size="icon"
        aria-label={t(notificationButtonLabel)}
        title={t(notificationButtonLabel)}
        disabled={(notificationAvailability !== 'ready' && notificationAvailability !== 'prompt') || notificationBusy}
        onClick={() => void toggleNotifications()}
      >
        {notificationsEnabled && notificationAvailability === 'ready' ? <BellRing /> : notificationAvailability === 'ready' || notificationAvailability === 'prompt' ? <Bell /> : <BellOff />}
      </Button> : null}
      <Button
        variant="outline"
        size="icon"
        aria-label={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
        title={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      >
        {theme === 'dark' ? <Sun /> : <Moon />}
      </Button>
      <Button variant="outline" size="sm" className="max-[390px]:size-8 max-[390px]:px-0" aria-label={t('Switch language')} onClick={() => setLocale(locale === 'en' ? 'zh-CN' : 'en')}>
        <Languages data-icon="inline-start" /><span className="max-[390px]:hidden">{locale === 'en' ? '中文' : t('English')}</span>
      </Button>
      <Button variant="outline" size="icon" aria-label={t('Refresh')} disabled={loading} onClick={() => {
        if (view === 'usage') setUsageRefresh((n) => n + 1);
        void reload(true);
      }}>
        <RefreshCw className={loading ? 'animate-spin' : ''} />
      </Button>
      {!standaloneId ? <ManagerConfigurationDialog
        client={client}
        configuration={configuration}
        disabled={connection !== 'online'}
        onModelsUpdated={setModelCatalog}
        notificationAvailability={notificationAvailability}
        notificationBusy={notificationBusy}
        notificationsEnabled={notificationsEnabled}
        onNotificationPreferenceChange={setNotificationPreference}
        onRequestNotificationPermission={requestNotificationPermission}
        onSave={saveConfiguration}
        workspace={workspace}
      /> : null}
      <ConnectionDialog apiUrl={apiUrl} onConnect={connect} />
    </>
  );
  const newRequirement = !standaloneId && (
    <NewRequirementDialog client={client} disabled={connection !== 'online'} modelCatalog={modelCatalog}
      sandboxes={sandboxes.filter((sandbox) => sandbox.status !== 'terminated')}
      onCreate={createRequirement} />
  );
  const phoneLink = (next: DashboardView, label: TranslationKey, Icon: typeof Activity) => (
    <Button variant={view === next ? 'secondary' : 'ghost'} className="h-12 min-w-0 flex-col gap-1 px-0 text-xs"
      aria-current={view === next ? 'page' : undefined}
      onClick={() => { navigation.leaveFor(next); setView(next); setToolsOpen(false); setSearchOpen(false); }}>
      <span className="relative">
        <Icon />
        {next === 'inbox' && !!inboxGroups?.pending.length && (
          <span aria-hidden="true" className="absolute -top-1.5 left-3 min-w-4 rounded-full bg-sky-700 px-1 text-[10px] leading-4 font-semibold text-white">
            {inboxGroups.pending.length > 99 ? '99+' : inboxGroups.pending.length}
          </span>
        )}
      </span>{t(label)}
    </Button>
  );

  if (!apiUrlReady) return <main className="grid min-h-dvh place-items-center bg-background text-foreground">{t('Loading…')}</main>;

  return (
    <main data-phone-board={phoneBoard || undefined} className={`${standaloneId ? 'flex h-dvh flex-col overflow-hidden' : 'min-h-screen'} bg-background text-foreground`}>
      {phoneBoard ? (
        <header className="sticky top-0 z-30 bg-card">
          <div className="flex items-center gap-1 px-3 py-1.5">
            <Image src="/logo.svg" alt="" width={28} height={28} className="mr-1 size-7" />
            <div className="min-w-0 flex-1">
              <div className="@container flex items-baseline gap-2">
                <h1 className="truncate text-base leading-5 font-semibold">{t(view === 'usage' ? 'Usage' : viewTitle)}</h1>
                {boardRangeLabel && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <span className="@max-[13rem]:hidden">{t(boardRangeLabel)}</span>
                    <span className="@min-[13rem]:hidden">
                      {timeRange === 'all' ? t('All') : formatDuration(timeRangeMilliseconds[timeRange] / 1000, t)}
                    </span>
                  </span>
                )}
              </div>
              <div className={`flex items-center gap-x-1.5 text-xs text-muted-foreground ${connection !== 'online' ? 'flex-wrap' : ''}`}>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className={`size-1.5 shrink-0 rounded-full ${connection === 'online' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                  <span className="truncate">{connection === 'online' ? workspaceName : t(connection === 'offline' ? 'Agent Manager offline' : 'Reconnecting')}</span>
                </span>
                {syncTime && <span className="shrink-0">{syncTime}</span>}
              </div>
            </div>
            {connection !== 'online' && (
              <Button variant="ghost" className="size-11" aria-label={t('Reconnect')} onClick={recoverPhone}><RefreshCw /></Button>
            )}
            {view !== 'usage' && (
              <Button variant="ghost" className="size-11" aria-label={t('Search')} aria-expanded={phoneSearch}
                onClick={() => { setSearchOpen(!phoneSearch); navigation.update({ query: '' }); setToolsOpen(false); }}>
                {phoneSearch ? <X /> : <Search />}
              </Button>
            )}
            {newRequirement}
          </div>
          {phoneSearch && (
            <div className="px-3 pb-2">
              <Input type="search" ref={phoneSearchInput} aria-label={t(searchLabel)} placeholder={t(searchLabel)} value={query}
                className="h-11 text-base" onChange={event => navigation.update({ query: event.target.value })} />
            </div>
          )}
          <nav className="phone-nav" aria-label={t('Main navigation')}>
            {toolsOpen && (
              <div className="mb-1 border-b pb-2">
                <div className="mb-2 grid grid-cols-4 gap-1">
                  {phoneLink('relationships', 'Tree', Network)}
                  {phoneLink('sandboxes', 'Workspaces', FolderGit2)}
                  {phoneLink('timers', 'Timers', Clock3)}
                  {phoneLink('usage', 'Usage', ChartNoAxesColumn)}
                </div>
                <div className="flex flex-wrap justify-center gap-1 [&_button]:size-11 [&_button]:px-0 [&_button_span]:hidden">{tools}</div>
              </div>
            )}
            <div className="grid grid-cols-5 gap-1">
              {phoneLink('requirements', 'Board', LayoutDashboard)}
              {phoneLink('inbox', 'Inbox', Inbox)}
              {phoneLink('sessions', 'Sessions', Activity)}
              {phoneLink('pull_requests', 'PRs', GitPullRequest)}
              <Button variant={toolsOpen ? 'secondary' : 'ghost'} className="h-12 flex-col gap-1 text-xs" aria-expanded={toolsOpen}
                onClick={() => setToolsOpen(value => !value)}>
                {toolsOpen ? <X /> : <Ellipsis />}{t('More')}
              </Button>
            </div>
          </nav>
        </header>
      ) : !(phone && standaloneId && selectedRequirement) && (
      <header className="sticky top-0 z-30 shrink-0 border-b border-border/80 bg-background/92 backdrop-blur-xl">
        <div className={`flex items-center gap-2 px-3 sm:gap-3 sm:px-4 lg:px-6 ${standaloneId ? 'h-14' : 'flex-wrap py-2 xl:h-14 xl:flex-nowrap xl:py-0'}`}>
          <div className="flex shrink-0 items-center gap-2.5">
            <Image src="/logo.svg" alt="" aria-hidden="true" width={32} height={32} className="size-8 shrink-0" />
            <div className="hidden sm:block">
              <p className="text-sm leading-4 font-semibold tracking-[-0.02em]">Code Factory</p>
              <p className="font-mono text-[9px] text-muted-foreground">v{version}</p>
            </div>
          </div>

          {standaloneId ? (
            <Button variant="ghost" size="sm" onClick={() => window.location.assign(window.location.pathname)} aria-label={t('Back to dashboard')} title={t('Back to dashboard')}>
              <ArrowLeft data-icon="inline-start" />
              <span className="hidden sm:inline">{t('Back to dashboard')}</span>
            </Button>
          ) : (
          <nav className="order-last grid w-full min-w-0 grid-cols-[1.3fr_0.85fr_0.85fr_1fr] items-center gap-1 py-1 max-sm:[&_button]:px-1 max-sm:[&_button]:text-xs max-sm:[&_svg]:hidden sm:flex sm:flex-wrap xl:order-none xl:ml-3 xl:h-full xl:w-auto xl:flex-1 xl:py-0" aria-label={t('Main navigation')}>
            <Button variant="ghost" size="sm" title={t('Requirement board')} className={view === 'requirements' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('requirements')}><LayoutDashboard data-icon="inline-start" />{t('Board')}</Button>
            <Button variant="ghost" size="sm" title={t('Requirement relationship tree')} className={view === 'relationships' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('relationships')}><Network data-icon="inline-start" />{t('Tree')}</Button>
            <Button variant="ghost" size="sm" title={t('Pull Requests')} className={view === 'pull_requests' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('pull_requests')}><GitPullRequest data-icon="inline-start" />{t('PRs')}</Button>
            <Button variant="ghost" size="sm" className={view === 'sessions' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('sessions')}><Activity data-icon="inline-start" />{t('Sessions')}</Button>
            <Button variant="ghost" size="sm" className={view === 'sandboxes' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('sandboxes')}><FolderGit2 data-icon="inline-start" />{t('Workspaces')}</Button>
            <Button variant="ghost" size="sm" className={view === 'timers' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('timers')}><Clock3 data-icon="inline-start" />{t('Timers')}</Button>
            <Button variant="ghost" size="sm" className={view === 'usage' ? 'bg-muted' : 'text-muted-foreground'} onClick={() => setView('usage')}><ChartNoAxesColumn data-icon="inline-start" />{t('Usage')}</Button>
          </nav>
          )}

          <div className={`ml-auto flex items-center gap-1 sm:gap-2 ${standaloneId ? '' : 'min-w-0 flex-1 flex-wrap justify-end lg:flex-none lg:flex-nowrap'}`}>
            <div title={workspaceLabel} className="hidden max-w-36 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[10px] lg:flex 2xl:max-w-64">
              <CircleDot className={`size-3 shrink-0 ${connection === 'online' ? 'text-emerald-500' : connection === 'reconnecting' ? 'text-amber-500' : 'text-rose-500'}`} />
              <span className="truncate font-mono">{workspaceName}</span>
            </div>
            {tools}
            {newRequirement}
          </div>
        </div>
      </header>
      )}

      {!phone && !standaloneId && view !== 'usage' ? <section className="border-b border-border/70 px-4 py-4 lg:px-6" aria-labelledby="overview-title">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 id="overview-title" className="text-xl font-semibold tracking-[-0.03em]">
                {t(viewTitle)}
              </h1>
              <Badge variant="secondary" className="font-mono text-[9px]">{connection === 'online' ? t('LIVE') : t('OFFLINE')}</Badge>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs">
            {view === 'relationships' ? (
              <>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums">{relationshipSummary.roots}</span><span className="text-muted-foreground">{t('Roots')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-sky-600">{relationshipSummary.linked}</span><span className="text-muted-foreground">{t('Linked')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-violet-600">{relationshipSummary.levels}</span><span className="text-muted-foreground">{t('Levels')}</span></div>
              </>
            ) : view === 'sandboxes' ? (
              <>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-emerald-600">{runningWorkspaces}</span><span className="text-muted-foreground">{t('Running workspaces')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums">{idleWorkspaces}</span><span className="text-muted-foreground">{t('Idle workspaces')}</span></div>
              </>
            ) : view === 'timers' ? (
              <>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-emerald-600">{activeTimers.length}</span><span className="text-muted-foreground">{t('Active')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums">{oneTimeTimers}</span><span className="text-muted-foreground">{t('One time')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-violet-600">{recurringTimers}</span><span className="text-muted-foreground">{t('Recurring')}</span></div>
              </>
            ) : (
              <>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums">{activeSessions}</span><span className="text-muted-foreground">{t('Running')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-violet-600">{waitingHumans}</span><span className="text-muted-foreground">{t('Needs input')}</span></div>
                <div><span className="mr-1.5 text-lg font-semibold tabular-nums text-rose-600">{failures}</span><span className="text-muted-foreground">{t('Failed')}</span></div>
              </>
            )}
            <div className="hidden h-7 w-px bg-border sm:block" />
            <div className="relative hidden sm:block">
              {view !== 'timers' && searching
                ? <LoaderCircle className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                : <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />}
              <Input aria-label={t(searchLabel)} title={t(searchLabel)} value={query} onChange={(event) => setQuery(event.target.value)} className="w-64 pr-3 pl-8 text-xs"
                placeholder={t(view === 'timers' || view === 'sandboxes' ? searchLabel : 'Search by text, ID or PR…')} />
            </div>
          </div>
        </div>
      </section> : null}

      {phoneBoard && syncWarning && !error && connection === 'online' && (
        <div role="alert" className="flex items-center justify-between gap-2 border-b bg-amber-500/5 px-3 text-sm text-amber-800 dark:text-amber-300">
          {t(syncWarning)}
          <Button variant="ghost" className="h-11" onClick={recoverPhone}><RefreshCw />{t('Refresh')}</Button>
        </div>
      )}
      {error ? (
        <div className="px-4 pt-4 lg:px-6">
          <Alert variant="destructive">
            <WifiOff />
            <AlertTitle>{connection === 'offline' ? t('Agent Manager not connected') : t('Operation incomplete')}</AlertTitle>
            <AlertDescription>{error} {connection === 'offline' ? t('Confirm that Agent Manager is running and allows access from http://localhost:3000.') : ''}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {searchError && view !== 'usage' ? (
        <div className="px-4 pt-4 lg:px-6">
          <Alert variant="destructive">
            <Search />
            <AlertTitle>{t('Search failed')}</AlertTitle>
            <AlertDescription>{searchError}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {!standaloneId && view === 'usage' ? (
        <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">{t('Loading…')}</div>}>
          <UsageDashboard key={apiUrl} client={client} refreshKey={usageRefresh} onOpenRequirement={openRequirementDetail} />
        </Suspense>
      ) : !standaloneId ? <>
      {phone ? (showPhoneProvider || showPhoneRange) && (
        <div className="flex gap-2 px-3 pb-2 bg-card">
          {showPhoneProvider && (
            <NativeSelect aria-label={t('Agent filter')} value={provider} className="min-w-0 flex-1 [&_select]:h-11 [&_select]:text-base"
              onChange={event => navigation.update({ provider: event.target.value as typeof provider })}>
              <NativeSelectOption value="all">{t('All Agents')}</NativeSelectOption>
              <NativeSelectOption value="codex">Codex</NativeSelectOption>
              <NativeSelectOption value="claude-code">Claude Code</NativeSelectOption>
              <NativeSelectOption value="native-agent">Native Agent</NativeSelectOption>
            </NativeSelect>
          )}
          {showPhoneRange && (
            <NativeSelect aria-label={view === 'timers' ? t('Timer activity within') : t('Created within')}
              value={timeRange} className="min-w-0 flex-1 [&_select]:h-11 [&_select]:text-base"
              onChange={event => navigation.update({ range: event.target.value as TimeRange })}>
              {timeRangeOptions.map(option => <NativeSelectOption key={option.value} value={option.value}>{t(option.label)}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </div>
      ) : (
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-4 py-2.5 lg:px-6">
        <Button variant="secondary" size="xs" className="max-w-full" title={workspace?.root}><FolderGit2 data-icon="inline-start" /><span className="truncate">{workspaceLabel}</span></Button>
        <Button variant={provider === 'all' ? 'ghost' : 'secondary'} size="xs" className={provider === 'all' ? 'text-muted-foreground' : ''} onClick={cycleProvider}>{provider === 'all' ? t('All Agents') : providerLabel(provider)}</Button>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Clock3 className="size-3.5" aria-hidden="true" />
          <NativeSelect
            size="sm"
            value={timeRange}
            onChange={(event) => setDesktopRange(event.target.value as TimeRange)}
            aria-label={view === 'timers' ? t('Timer activity within') : t('Created within')}
            className="[&_select]:text-[10px]"
          >
            {timeRangeOptions.map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>{t(option.label)}</NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <span className="ml-auto text-[10px] text-muted-foreground">{lastSynced ? t('Last synced {time}', { time: lastSynced.toLocaleTimeString(locale === 'zh-CN' ? 'zh-CN' : 'en-US') }) : apiUrl}</span>
      </div>
      )}

      <section className={phone ? 'phone-board' : 'kanban-scroll overflow-x-auto'} aria-label={t(boardLabel)}>
        {phone && (view === 'requirements' || view === 'sessions' || view === 'inbox') ? (
          <PhoneRequirements key={apiUrl} previews={previews} items={view === 'sessions' ? filteredSessions : filteredRequirements}
            unread={unread}
            inbox={activeInbox ? {
              groups: activeInbox, filter: navigation.filters.inbox, select: inbox => navigation.update({ inbox }),
            } : undefined}
            selection={navigation.filters.selection} onSelect={selection => navigation.update({ selection })}
            matches={normalizedQuery ? searchMatchByRequirement : null} loading={loading} searching={searching}
            onOpen={id => openRequirementDetail(id, view === 'sessions' ? 'sessions' : 'requirements')} age={value => formatAge(value, t)}
            sessions={view === 'sessions' ? {
              configuration: agentConfigurationLabel,
              identifiers: item => `REQ-${shortId(item.id)} · ses-${shortId(item.session.id)}`,
              busyId, offline: connection !== 'online',
              onRetry: id => void runAction(id, () => client.retryRequirement(id), applyRequirementAction).catch(() => undefined),
            } : undefined} />
        ) : view === 'requirements' ? (
          <div className="grid min-h-[calc(100vh-176px)] min-w-max grid-cols-4 gap-4 p-4 lg:p-5">
            {requirementColumns.map((column) => {
              const items = filteredRequirements.filter((item) => item.status === column.status);
              return (
                <section key={column.status} className="w-[300px]" aria-labelledby={`requirement-${column.status}`}>
                  <header className="mb-3 flex items-center gap-2 px-1">
                    <span className={`size-1.5 rounded-full ${column.tone}`} />
                    <h2 id={`requirement-${column.status}`} title={column.status === 'waiting_confirmation' ? t('Awaiting confirmation') : undefined} className="text-xs font-semibold">{t(column.title)}</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
                  </header>
                  <div className="space-y-2.5">
                    {items.map((item) => (
                      <RequirementCard
                        key={item.id}
                        requirement={item}
                        searchMatch={normalizedQuery ? searchMatchByRequirement.get(item.id) : undefined}
                        busy={busyId === item.id}
                        onOpen={() => openRequirementDetail(item.id)}
                        onStart={() => openRequirementDetail(item.id)}
                        onDelete={() => void runAction(
                          item.id,
                          () => client.deleteRequirement(item.id),
                          () => {
                            removeRequirementState([item.id]);
                            setSearchRevision((value) => value + 1);
                          },
                        ).catch(() => undefined)}
                        onConfirm={() => void runAction(
                          item.id,
                          () => client.confirmRequirement(item.id),
                          (requirement) => setRequirements((current) => applyRequirementScopedUpdate(
                            current,
                            requirement.id,
                            removedRequirementIdsRef.current,
                            (acceptedCurrent) => upsertRequirement(acceptedCurrent, requirement),
                          )),
                        ).catch(() => undefined)}
                      />
                    ))}
                    {items.length === 0 ? <div className="grid min-h-24 place-items-center rounded-xl border border-dashed border-border text-[10px] text-muted-foreground">{loading ? t('Loading…') : t('No requirements')}</div> : null}
                  </div>
                </section>
              );
            })}
          </div>
        ) : view === 'relationships' ? (
          <RequirementTreeView
            requirements={requirements}
            visibleRequirementIds={filteredRequirementIds}
            loading={loading}
            filtered={normalizedQuery.length > 0 || provider !== 'all' || timeRange !== 'all'}
            onOpen={(requirementId) => openRequirementDetail(requirementId, 'relationships')}
          />
        ) : view === 'pull_requests' ? (
          <div className="grid min-h-[calc(100vh-176px)] min-w-max grid-cols-4 gap-4 p-4 lg:p-5">
            {pullRequestColumns.map((column) => {
              const items = filteredPullRequests.filter((item) => item.status === column.status);
              return (
                <section key={column.status} className="w-[320px]" aria-labelledby={`pull-request-${column.status}`}>
                  <header className="mb-3 flex items-center gap-2 px-1">
                    <span className={`size-1.5 rounded-full ${column.tone}`} />
                    <h2 id={`pull-request-${column.status}`} className="text-xs font-semibold">{t(column.title)}</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
                  </header>
                  <div className="space-y-2.5">
                    {items.map((pullRequest) => (
                      <PullRequestCard
                        key={pullRequest.id}
                        client={client}
                        pullRequest={pullRequest}
                        requirement={requirements.find((requirement) => requirement.id === pullRequest.requirementId)}
                        activeReview={reviewRequests.find((review) => review.pullRequestId === pullRequest.id && review.status === 'running')}
                        busy={busyPullRequestId === pullRequest.id}
                        modelCatalog={modelCatalog}
                        onReview={(reviewer) => requestReview(pullRequest.id, reviewer)}
                      />
                    ))}
                    {items.length === 0 ? (
                      <div className="grid min-h-24 place-items-center rounded-xl border border-dashed border-border text-[10px] text-muted-foreground">
                        {loading ? t('Loading…') : t('No Pull Requests')}
                      </div>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        ) : view === 'sandboxes' ? (
          <div className="w-full p-4 lg:p-5">
            <Dialog open={createPathOpen} onOpenChange={(open) => { setCreatePathOpen(open); if (open) setCreatePathError(null); }}>
              <DialogTrigger render={<Button className="mb-4" disabled={connection !== 'online'} />}>
                <Plus data-icon="inline-start" />{t('Create workspace')}
              </DialogTrigger>
              <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
                <form onSubmit={(event) => void createSandbox(event)}>
                  <DialogHeader>
                    <DialogTitle>{t('Create workspace')}</DialogTitle>
                  </DialogHeader>
                  {createPathError ? <Alert variant="destructive" className="mt-4">
                    <TriangleAlert /><AlertTitle>{t('Failed to create workspace')}</AlertTitle>
                    <AlertDescription>{createPathError}</AlertDescription>
                  </Alert> : null}
                  <FieldGroup className="my-5 gap-4">
                    <Field>
                      <FieldLabel htmlFor="execution-path-kind">{t('Workspace type')}</FieldLabel>
                      <NativeSelect id="execution-path-kind" className="w-full" value={createPathKind}
                        onChange={(event) => setCreatePathKind(event.target.value as 'local' | 'e2b')}>
                        <NativeSelectOption value="local">{t('Local workspace')}</NativeSelectOption>
                        <NativeSelectOption value="e2b">{t('E2B sandbox')}</NativeSelectOption>
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="execution-path-name">{t('Workspace name')}</FieldLabel>
                      <Input id="execution-path-name" name="name" required maxLength={80} />
                    </Field>
                    {createPathKind === 'local' ? (
                      <Field>
                        <FieldLabel htmlFor="execution-path-cwd">{t('Local directory')}</FieldLabel>
                        <Input id="execution-path-cwd" name="cwd" required placeholder="/path/to/repository" />
                        <p className="text-xs text-muted-foreground">{t('The directory must already exist on the Agent Manager host.')}</p>
                      </Field>
                    ) : (
                      <>
                        <Field>
                          <FieldLabel htmlFor="execution-path-domain">{t('E2B domain')}</FieldLabel>
                          <Input id="execution-path-domain" name="domain" placeholder="e2b.app" aria-describedby="execution-path-domain-hint" />
                          <p id="execution-path-domain-hint" className="text-xs text-muted-foreground">{t('Leave blank to use e2b.app.')}</p>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="execution-path-key">{t('E2B API key')}</FieldLabel>
                          <Input id="execution-path-key" name="apiKey" type="password" required autoComplete="off" placeholder={t('E2B API key (E2B_API_KEY)')} />
                        </Field>
                        <p className="text-xs text-muted-foreground">{t('The Agent can clone a repository and prepare tools when the task needs them.')}</p>
                        <details className="rounded-lg border border-border p-3 text-sm">
                          <summary className="cursor-pointer font-medium">{t('Advanced E2B options')}</summary>
                          <div className="mt-3 grid gap-3">
                            <Input name="providerSandboxId" aria-label={t('Existing E2B sandbox ID')} placeholder={t('Existing E2B sandbox ID (optional)')} />
                            <Input name="template" aria-label={t('E2B template')} placeholder={t('E2B template (default: base)')} />
                            <WorkspaceEnvironmentVariables key={createPathOpen ? 'open' : 'closed'} />
                          </div>
                        </details>
                      </>
                    )}
                  </FieldGroup>
                  <DialogFooter>
                    <DialogClose render={<Button type="button" variant="outline" />}>{t('Cancel')}</DialogClose>
                    <Button type="submit" disabled={creatingSandbox}>{creatingSandbox ? <LoaderCircle className="animate-spin" /> : null}{t('Create')}</Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
            <Dialog open={selectedWorkspace !== undefined} onOpenChange={(open) => {
              if (!open) {
                setSelectedWorkspaceId(null);
                setWorkspaceDialogMode('details');
                setWorkspaceDialogError(null);
              }
            }}>
              <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
                {selectedWorkspace && workspaceDialogMode === 'edit' ? <form key={selectedWorkspace.id} onSubmit={(event) => void saveWorkspace(event)}>
                  <DialogHeader>
                    <DialogTitle>{t('Edit workspace')}</DialogTitle>
                    <DialogDescription>{selectedWorkspace.kind === 'local' ? t('Local workspace') : t('E2B sandbox')}</DialogDescription>
                  </DialogHeader>
                  {workspaceDialogError ? <Alert variant="destructive" className="mt-4">
                    <TriangleAlert /><AlertTitle>{t('Failed to update workspace')}</AlertTitle>
                    <AlertDescription>{workspaceDialogError}</AlertDescription>
                  </Alert> : null}
                  <FieldGroup className="my-5 gap-4">
                    <Field>
                      <FieldLabel htmlFor="edit-workspace-name">{t('Workspace name')}</FieldLabel>
                      <Input id="edit-workspace-name" name="name" required maxLength={80} defaultValue={selectedWorkspace.name} />
                    </Field>
                    {selectedWorkspace.kind === 'local' ? <Field>
                      <FieldLabel htmlFor="edit-workspace-cwd">{t('Local directory')}</FieldLabel>
                      <Input id="edit-workspace-cwd" name="cwd" required defaultValue={selectedWorkspace.cwd ?? ''} />
                    </Field> : null}
                    {selectedWorkspace.kind === 'e2b' ? <>
                      <Field>
                        <FieldLabel htmlFor="edit-workspace-domain">{t('E2B domain')}</FieldLabel>
                        <Input id="edit-workspace-domain" name="domain" value={editedWorkspaceDomain}
                          onChange={(event) => setEditedWorkspaceDomain(event.target.value)}
                          placeholder="e2b.app" aria-describedby="edit-workspace-domain-hint" />
                        <p id="edit-workspace-domain-hint" className="text-xs text-muted-foreground">{t('Leave blank to use e2b.app.')}</p>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="edit-workspace-key">{t('E2B API key')}</FieldLabel>
                        <Input id="edit-workspace-key" name="apiKey" type="password" autoComplete="off"
                          placeholder={t('Leave blank to keep current key')} />
                      </Field>
                      <WorkspaceEnvironmentVariables names={selectedWorkspace.environmentVariableNames ?? []} />
                    </> : null}
                  </FieldGroup>
                  <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => { setWorkspaceDialogMode('details'); setWorkspaceDialogError(null); }}>{t('Cancel')}</Button>
                    <Button type="submit" disabled={savingWorkspace}>{savingWorkspace ? <LoaderCircle className="animate-spin" /> : null}{t('Save changes')}</Button>
                  </DialogFooter>
                </form> : selectedWorkspace && workspaceDialogMode === 'delete' ? <>
                  <DialogHeader>
                    <DialogTitle>{t('Delete workspace?')}</DialogTitle>
                    <DialogDescription>{t(selectedWorkspace.kind === 'e2b'
                      ? 'Delete this E2B sandbox and its remote files?' : 'Remove this local workspace?')}</DialogDescription>
                  </DialogHeader>
                  {workspaceDialogError ? <Alert variant="destructive">
                    <TriangleAlert /><AlertTitle>{t('Sandbox action failed')}</AlertTitle>
                    <AlertDescription>{workspaceDialogError}</AlertDescription>
                  </Alert> : null}
                  <DialogFooter>
                    <Button type="button" variant="outline" disabled={busySandboxId === selectedWorkspace.id}
                      onClick={() => { setWorkspaceDialogMode('details'); setWorkspaceDialogError(null); }}>{t('Cancel')}</Button>
                    <Button type="button" variant="destructive" disabled={busySandboxId === selectedWorkspace.id}
                      onClick={() => void changeSandbox(selectedWorkspace.id, 'delete')}>
                      {busySandboxId === selectedWorkspace.id ? <LoaderCircle className="animate-spin" /> : <Trash2 data-icon="inline-start" />}{t('Delete')}
                    </Button>
                  </DialogFooter>
                </> : selectedWorkspace ? <>
                  <DialogHeader>
                    <DialogTitle>{selectedWorkspace.id === 'local' ? t('Default workspace') : selectedWorkspace.name}</DialogTitle>
                    <DialogDescription>{t(selectedWorkspace.kind === 'e2b' ? 'E2B sandbox' : 'Local workspace')}</DialogDescription>
                  </DialogHeader>
                  {workspaceDialogError ? <Alert variant="destructive">
                    <TriangleAlert /><AlertTitle>{t('Sandbox action failed')}</AlertTitle>
                    <AlertDescription>{workspaceDialogError}</AlertDescription>
                  </Alert> : null}
                  <dl className="grid gap-3 rounded-lg border border-border p-3 text-xs sm:grid-cols-2">
                    <div className="min-w-0 sm:col-span-2">
                      <dt className="text-muted-foreground">{t(selectedWorkspace.kind === 'e2b' ? 'Remote working directory' : 'Local directory')}</dt>
                      <dd className="mt-1 break-all font-mono">{selectedWorkspace.cwd ?? t('Sandbox default directory')}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t('Requirements')}</dt>
                      <dd className="mt-1">{workspaceRequirements.get(selectedWorkspace.id)?.total ?? 0}</dd>
                    </div>
                    {selectedWorkspace.kind === 'e2b' ? <>
                      <div><dt className="text-muted-foreground">{t('Sandbox status')}</dt><dd className="mt-1">{t(selectedWorkspaceStatus)}</dd></div>
                      {selectedWorkspace.providerSandboxId ? <div className="min-w-0 sm:col-span-2"><dt className="text-muted-foreground">{t('Existing E2B sandbox ID')}</dt><dd className="mt-1 break-all font-mono">{selectedWorkspace.providerSandboxId}</dd></div> : null}
                      <div><dt className="text-muted-foreground">{t('E2B template')}</dt><dd className="mt-1 break-all">{selectedWorkspace.template}</dd></div>
                      <div><dt className="text-muted-foreground">{t('E2B domain')}</dt><dd className="mt-1 break-all">{selectedWorkspace.domain}</dd></div>
                      {selectedWorkspace.environmentVariableNames?.length ? <div className="min-w-0 sm:col-span-2"><dt className="text-muted-foreground">{t('Environment variables')}</dt><dd className="mt-1 break-all font-mono">{selectedWorkspace.environmentVariableNames.join(', ')}</dd></div> : null}
                      <div className="min-w-0 sm:col-span-2"><dt className="text-muted-foreground">{t('Credential reference')}</dt><dd className="mt-1 break-all font-mono">{selectedWorkspace.credentialRef ?? selectedWorkspace.credentialEnvVar}</dd></div>
                      {selectedWorkspace.checkedAt ? <div className="sm:col-span-2"><dt className="text-muted-foreground">{t('Last checked')}</dt><dd className="mt-1">{new Date(selectedWorkspace.checkedAt).toLocaleString(locale)}</dd></div> : null}
                    </> : null}
                  </dl>
                  <DialogFooter className="flex-wrap sm:justify-between">
                    <div className="flex flex-wrap gap-2">
                      {selectedWorkspace.id !== 'local' ? <>
                        <Button type="button" variant="destructive" disabled={busySandboxId === selectedWorkspace.id || (workspaceRequirements.get(selectedWorkspace.id)?.total ?? 0) > 0}
                          onClick={() => { setWorkspaceDialogMode('delete'); setWorkspaceDialogError(null); }}>
                          <Trash2 data-icon="inline-start" />{t('Delete')}
                        </Button>
                        {selectedWorkspace.kind === 'e2b' ? <>
                          <Button type="button" variant="outline" disabled={busySandboxId === selectedWorkspace.id}
                            onClick={() => void changeSandbox(selectedWorkspace.id, 'health')}>{t('Check health')}</Button>
                          <Button type="button" variant="outline" disabled={busySandboxId === selectedWorkspace.id || selectedWorkspace.status === 'terminated'}
                            onClick={() => void changeSandbox(selectedWorkspace.id, selectedWorkspace.status === 'paused' ? 'resume' : 'pause')}>
                            {t(selectedWorkspace.status === 'paused' ? 'Resume' : 'Pause')}
                          </Button>
                        </> : null}
                      </> : null}
                    </div>
                    {selectedWorkspace.id === 'local'
                      ? <DialogClose render={<Button type="button" variant="outline" />}>{t('Close')}</DialogClose>
                      : <Button type="button" onClick={() => {
                          setEditedWorkspaceDomain(selectedWorkspace.domain ?? '');
                          setWorkspaceDialogMode('edit'); setWorkspaceDialogError(null);
                        }}>{t('Edit workspace')}</Button>}
                  </DialogFooter>
                </> : null}
              </DialogContent>
            </Dialog>
            <div className="grid min-h-[calc(100vh-176px)] min-w-max grid-cols-2 gap-3">
              {workspaceColumns.map((column) => {
                const items = filteredSandboxes.filter((sandbox) =>
                  ((workspaceRequirements.get(sandbox.id)?.doing ?? 0) > 0 ? 'running' : 'idle') === column.state);
                return (
                  <section key={column.state} className="w-[266px]" aria-labelledby={`workspace-${column.state}`}>
                    <header className="mb-3 flex items-center gap-2 px-1">
                      <span className={`size-1.5 rounded-full ${column.tone}`} />
                      <h2 id={`workspace-${column.state}`} className="text-xs font-semibold">{t(column.title)}</h2>
                      <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
                    </header>
                    <div className="space-y-2.5">
                      {items.map((sandbox) => {
                        const summary = workspaceRequirements.get(sandbox.id);
                        const sandboxStatus: TranslationKey = sandbox.status === 'running' ? 'Running' : sandbox.status === 'paused' ? 'Paused'
                          : sandbox.status === 'terminated' ? 'Terminated' : sandbox.status === 'unreachable' ? 'Unreachable' : 'Unknown';
                        return (
                          <button key={sandbox.id} type="button" onClick={() => { setSelectedWorkspaceId(sandbox.id); setWorkspaceDialogMode('details'); setWorkspaceDialogError(null); }}
                            className="group block w-full min-w-0 rounded-xl border border-border/80 bg-card p-3.5 text-left shadow-[0_1px_2px_oklch(0.18_0.02_255/0.05)] transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className={`size-2 shrink-0 rounded-full ${column.tone}`} />
                              <span className="min-w-0 truncate text-xs font-semibold group-hover:underline" title={sandbox.id === 'local' ? t('Default workspace') : sandbox.name}>
                                {sandbox.id === 'local' ? t('Default workspace') : sandbox.name}
                              </span>
                            </span>
                            {sandbox.id !== 'local' ? <span className="mt-1.5 block text-[10px] text-muted-foreground">
                              {t(sandbox.kind === 'e2b' ? 'E2B sandbox' : 'Local workspace')}
                              {sandbox.kind === 'e2b' ? ` · ${t(sandboxStatus)}` : null}
                            </span> : null}
                            <span className="mt-2 block truncate font-mono text-[10px] text-muted-foreground" title={sandbox.cwd ?? t('Sandbox default directory')}>{sandbox.cwd ?? t('Sandbox default directory')}</span>
                            <span className="mt-2 block text-[10px] text-muted-foreground">{summary?.total ?? 0} {t('Requirements')}</span>
                          </button>
                        );
                      })}
                      {items.length === 0 ? (
                        <div className="grid min-h-24 place-items-center rounded-xl border border-dashed border-border text-[10px] text-muted-foreground">
                          {loading ? t('Loading…') : t('No workspaces')}
                        </div>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        ) : view === 'timers' ? (
          <div className="grid min-h-[calc(100vh-176px)] min-w-max grid-cols-3 gap-3 p-4 lg:p-5">
            {agentTimerColumns.map((column) => {
              const items = filteredAgentTimers.filter((item) => item.status === column.status);
              return (
                <section key={column.status} className="w-[266px]" aria-labelledby={`timer-${column.status}`}>
                  <header className="mb-3 flex items-center gap-2 px-1">
                    <span className={`size-1.5 rounded-full ${column.tone}`} />
                    <h2 id={`timer-${column.status}`} className="text-xs font-semibold">{t(column.title)}</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
                  </header>
                  <div className="space-y-2.5">
                    {items.map((timer) => (
                      <AgentTimerCard
                        key={timer.id}
                        timer={timer}
                        requirement={requirementsById.get(timer.requirementId)}
                        onOpenRequirement={() => openRequirementDetail(timer.requirementId, 'timers')}
                      />
                    ))}
                    {items.length === 0 ? (
                      <div className="grid min-h-24 place-items-center rounded-xl border border-dashed border-border text-[10px] text-muted-foreground">
                        {loading ? t('Loading…') : t('No timers')}
                      </div>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="grid min-h-[calc(100vh-176px)] min-w-max grid-cols-5 gap-3 p-4 lg:p-5">
            {sessionColumns.map((column) => {
              const items = filteredSessions.filter((item) => item.session.state === column.state);
              return (
                <section key={column.state} className="w-[266px]" aria-labelledby={`session-${column.state}`}>
                  <header className="mb-3 flex items-center gap-2 px-1">
                    <span className={`size-1.5 rounded-full ${column.tone}`} />
                    <h2 id={`session-${column.state}`} className="text-xs font-semibold">{t(column.title)}</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
                  </header>
                  <div className="space-y-2.5">
                    {items.map((item) => (
                      <SessionCard
                        key={item.session.id}
                        requirement={item}
                        busy={busyId === item.id}
                        onOpen={() => openRequirementDetail(item.id, 'sessions')}
                        onRetry={() => void runAction(
                          item.id,
                          () => client.retryRequirement(item.id),
                          applyRequirementAction,
                        ).catch(() => undefined)}
                      />
                    ))}
                    {items.length === 0 ? <div className="grid min-h-24 place-items-center rounded-xl border border-dashed border-border text-[10px] text-muted-foreground">{t('No Sessions')}</div> : null}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </section>
      </> : null}

      {standaloneId && !selectedRequirement ? (
        <output className="grid min-h-0 flex-1 place-items-center p-6 text-sm text-muted-foreground">
          {loading ? t('Loading…') : error ? t('Agent Manager not connected') : t('Requirement not found or no longer available.')}
        </output>
      ) : null}

      <RequirementDetail
        phone={phone}
        inbox={inbox}
        onNext={nextItem && nextItem.id !== selectedId ? () => openRequirementDetail(nextItem.id) : undefined}
        connection={connection}
        error={error}
        syncWarning={syncWarning && t(syncWarning)}
        syncTime={syncTime}
        onReconnect={recoverPhone}
        onSwitch={() => {
          if (!selectedId) return;
          if (detailMode === 'trace' && loadedConversationRequirementId === selectedId) {
            setDetailMode('conversation');
          } else {
            openRequirementDetail(selectedId, detailMode === 'conversation' ? 'sessions' : 'requirements');
          }
        }}
        client={client}
        key={selectedRequirement ? `${selectedRequirement.id}:${phone ? 'phone' : detailMode}` : 'closed'}
        requirement={selectedRequirement}
        runs={selectedRuns}
        tracesByRun={agentTraces}
        loadedTraceRequirementIds={loadedTraceRequirementIds}
        messages={selectedMessages}
        agentTimers={agentTimers.filter((timer) => timer.requirementId === selectedId)}
        pullRequests={selectedPullRequests}
        reviewRequests={reviewRequests}
        modelCatalog={modelCatalog}
        sandboxes={sandboxes.filter((sandbox) => sandbox.status !== 'terminated')}
        assignedWorkspace={sandboxes.find((sandbox) => sandbox.id === (selectedRequirement?.sandboxId ?? 'local')) ?? null}
        messageLoading={selectedMessageLoading}
        hasOlderMessages={hasOlderMessages}
        olderMessagesLoading={olderMessagesLoading}
        onLoadOlderMessages={loadOlderMessages}
        messagesReady={loadedConversationRequirementId === selectedId && !selectedMessageLoading}
        busy={selectedRequirement
          ? busyId === selectedRequirement.id || interruptingRequirementIds.has(selectedRequirement.id)
          : false}
        busyPullRequestId={busyPullRequestId}
        detailMode={detailMode}
        standalone={standaloneId !== null}
        apiUrl={apiUrl}
        onOpenChange={(open) => { if (!open) setSelectedId(null); }}
        onStart={(message, attachments = []) => selectedRequirement ? runAction(
          selectedRequirement.id,
          async () => {
            const attachmentIds = await uploadMessageAttachments(selectedRequirement.id, attachments);
            return await client.startRequirement(selectedRequirement.id, message, attachmentIds);
          },
          applyRequirementAction,
        ).then(() => undefined) : Promise.resolve()}
        onUpdateDetails={(input) => selectedRequirement ? runAction(
          selectedRequirement.id,
          () => client.updateRequirement(selectedRequirement.id, input),
          (requirement) => {
            setRequirements((current) => applyRequirementScopedUpdate(
              current,
              requirement.id,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => upsertRequirement(acceptedCurrent, requirement),
            ));
            setSearchRevision((value) => value + 1);
          },
        ).then(() => undefined) : Promise.resolve()}
        onUpdateAgentConfiguration={(configuration) => selectedRequirement ? runAction(
          selectedRequirement.id,
          () => client.updateRequirementAgentConfiguration(selectedRequirement.id, configuration),
          (requirement) => {
            setRequirements((current) => applyRequirementScopedUpdate(
              current,
              requirement.id,
              removedRequirementIdsRef.current,
              (acceptedCurrent) => upsertRequirement(acceptedCurrent, requirement),
            ));
            setSearchRevision((value) => value + 1);
          },
        ).then(() => undefined) : Promise.resolve()}
        onReply={(message, attachments = []) => selectedRequirement
          ? replyToRequirement(selectedRequirement.id, message, attachments)
          : Promise.resolve()}
        onDelete={() => {
          if (!selectedRequirement) return;
          void runAction(
            selectedRequirement.id,
            () => client.deleteRequirement(selectedRequirement.id),
            () => {
              removeRequirementState([selectedRequirement.id]);
              setSearchRevision((value) => value + 1);
            },
          ).catch(() => undefined);
        }}
        onStop={() => selectedRequirement
          ? stopRequirement(selectedRequirement.id)
          : Promise.resolve()}
        onConfirm={() => selectedRequirement ? runAction(
          selectedRequirement.id,
          () => client.confirmRequirement(selectedRequirement.id),
          (requirement) => setRequirements((current) => applyRequirementScopedUpdate(
            current,
            requirement.id,
            removedRequirementIdsRef.current,
            (acceptedCurrent) => upsertRequirement(acceptedCurrent, requirement),
          )),
        ).then(() => undefined) : Promise.resolve()}
        onReview={requestReview}
        onCreateAgentTimer={createAgentTimer}
        onCancelAgentTimer={cancelAgentTimer}
        onLoadTrace={loadRequirementAgentTrace}
      />

      {!phone && !standaloneId && view !== 'usage' ? <div className="fixed right-4 bottom-4 hidden items-center gap-2 rounded-lg border border-border bg-card/95 px-3 py-2 text-[10px] text-muted-foreground shadow-lg backdrop-blur sm:flex">
        <Terminal className="size-3.5" />
        <span>{connection === 'online' ? t('Agent Manager online') : connection === 'reconnecting' ? t('Reconnecting') : t('Agent Manager offline')}</span>
        <span className={`size-1.5 rounded-full ${connection === 'online' ? 'bg-emerald-500' : connection === 'reconnecting' ? 'bg-amber-500' : 'bg-rose-500'}`} />
      </div> : null}
    </main>
  );
}

export default function Home() {
  return <I18nProvider><Dashboard /></I18nProvider>;
}
