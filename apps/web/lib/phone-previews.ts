import type { AgentManagerClient, RequirementMessageDto } from './agent-manager-client';

type Preview = {
  text: string;
  sequence: number;
  version: string;
  checkedAt: number;
};

// Owned by one dashboard and Manager. Retain short snippets only, never files or full histories.
export class PhonePreviews {
  private readonly previews = new Map<string, Preview>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly listeners = new Map<string, Set<() => void>>();

  private readonly client: Pick<AgentManagerClient, 'listMessagePage'>;

  constructor(client: Pick<AgentManagerClient, 'listMessagePage'>) {
    this.client = client;
  }

  read(id: string) {
    return this.previews.get(id)?.text ?? '';
  }

  subscribe(id: string, listener: () => void) {
    const listeners = this.listeners.get(id) ?? new Set();
    this.listeners.set(id, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(id);
    };
  }

  record(message: RequirementMessageDto, version?: string) {
    const id = message.requirementId;
    const old = this.previews.get(id);
    if (old && (message.sequence < old.sequence || (message.sequence === old.sequence && !version))) return;
    this.previews.delete(id);
    this.previews.set(id, {
      text: message.body.trim().slice(0, 240) || message.attachments?.[0]?.fileName || '',
      sequence: message.sequence,
      version: version ?? old?.version ?? '',
      checkedAt: Date.now(),
    });
    if (this.previews.size > 128) {
      const oldest = this.previews.keys().next().value;
      if (oldest !== undefined) this.previews.delete(oldest);
    }
    this.listeners.get(id)?.forEach(listener => listener());
  }

  async load(id: string, version: string): Promise<void> {
    const key = id + ':' + version;
    const old = this.previews.get(id);
    if (old && old.version === version && Date.now() - old.checkedAt < 60_000) return;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const request = this.client.listMessagePage(id, { limit: 1 }).then(({ items }) => {
      const last = items.at(-1);
      if (last?.requirementId === id) this.record(last, version);
    }).catch(() => {
      // Keep the last known preview or the task description during a connection interruption.
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }
}
