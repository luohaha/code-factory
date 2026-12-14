import type { AgentManagerClient, RequirementDto, RequirementMessageDto } from './agent-manager-client';

export type InboxFilter = 'pending' | 'failed' | 'waiting' | 'running' | 'unread';
export type Unread = ReadonlyMap<string, readonly number[]>;
export const emptyUnread: Unread = new Map();

export function groupInbox(items: RequirementDto[], unread: Unread) {
  const groups: Record<InboxFilter, RequirementDto[]> = {
    pending: [], failed: [], waiting: [], running: [], unread: [],
  };
  for (const item of [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (item.status === 'cancelled') continue;
    if (item.session.state === 'failed') groups.failed.push(item);
    else if (item.session.state === 'running') groups.running.push(item);
    else if (item.status === 'waiting_confirmation' || item.session.state === 'waiting_human') groups.waiting.push(item);
    if (unread.has(item.id)) groups.unread.push(item);
  }
  const pending = new Map<string, RequirementDto>();
  for (const item of [...groups.failed, ...groups.waiting, ...groups.unread]) pending.set(item.id, item);
  groups.pending = [...pending.values()];
  return groups;
}

type Message = Pick<RequirementMessageDto, 'requirementId' | 'sequence' | 'author' | 'createdAt'>;
type Receipt = { read: number; unread: number[] };
type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>;
type Reader = Pick<AgentManagerClient, 'listMessagePage'>;

function validSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

// Browser-local human receipts. The Manager's consumption cursor belongs to the RD agent.
export class PhoneInbox {
  private readonly key: string;
  private readonly storage?: StorageAccess;
  private readonly listeners = new Set<() => void>();
  private readonly receipts = new Map<string, Receipt>();
  private snapshot: Unread = emptyUnread;
  private since = Date.now();
  private checkpoint = 0;
  private scanning = false;

  constructor(manager: string, storage?: StorageAccess) {
    this.key = 'code-factory.phone-inbox.v1:' + manager;
    try {
      this.storage = storage ?? window.localStorage;
      this.merge(this.storage.getItem(this.key));
    } catch {
      // In-memory receipts still work when persistent storage is blocked.
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.snapshot;

  onStorage = (event: StorageEvent) => {
    if (event.key === this.key) this.merge(event.newValue);
  };

  private merge(value: string | null) {
    if (!value) return;
    try {
      const data = JSON.parse(value);
      if (!validSequence(data.since) || !Array.isArray(data.rows)) return;
      this.since = Math.min(this.since, data.since);
      if (validSequence(data.checkpoint)) this.checkpoint = Math.max(this.checkpoint, data.checkpoint);
      for (const row of data.rows) {
        if (!Array.isArray(row)) continue;
        const [id, cursor, pending] = row;
        if (typeof id !== 'string' || !Array.isArray(pending)) continue;
        const current = this.receipts.get(id);
        const read = Math.max(current?.read ?? 0, validSequence(cursor) ? cursor : 0);
        const sequences = [...(current?.unread ?? []), ...pending.filter(validSequence)];
        const unread = [...new Set(sequences)].filter(n => n > read).sort((a, b) => a - b);
        this.receipts.set(id, { read, unread });
      }
      this.publish(false);
    } catch {
      // A malformed local value must not prevent opening the dashboard.
    }
  }

  private publish(save = true) {
    const pending = new Map<string, number[]>();
    for (const [id, receipt] of this.receipts) {
      if (receipt.unread.length) pending.set(id, receipt.unread);
    }
    this.snapshot = pending;
    if (save) {
      try {
        const rows = Array.from(this.receipts, ([id, row]) => [id, row.read, row.unread]);
        this.storage?.setItem(this.key, JSON.stringify({ since: this.since, checkpoint: this.checkpoint, rows }));
      } catch {
        // Keep the current tab usable even if storage is full.
      }
    }
    this.listeners.forEach(listener => listener());
  }

  receive(id: string, messages: readonly Message[], live = false) {
    const current = this.receipts.get(id) ?? { read: 0, unread: [] };
    const pending = new Set(current.unread);
    for (const message of messages) {
      if (message.requirementId !== id || message.author === 'human' || !validSequence(message.sequence)
        || message.sequence <= current.read || (!live && !(Date.parse(message.createdAt) > this.since))) continue;
      pending.add(message.sequence);
    }
    if (pending.size === current.unread.length) return;
    this.receipts.set(id, { read: current.read, unread: [...pending].sort((a, b) => a - b) });
    this.publish();
  }

  readThrough(id: string, sequence: number) {
    const current = this.receipts.get(id);
    if (!validSequence(sequence) || sequence <= (current?.read ?? 0)) return;
    this.receipts.set(id, { read: sequence, unread: current?.unread.filter(n => n > sequence) ?? [] });
    this.publish();
  }

  // The first mobile snapshot establishes a baseline. On resume, only changed or
  // running requirements need a scan. Keep the previous checkpoint on failure.
  async reconcile(client: Reader, items: RequirementDto[], preview?: (message: RequirementMessageDto) => void) {
    if (this.scanning) return;
    const now = Date.now();
    const previous = this.checkpoint;
    if (!previous) {
      this.checkpoint = now;
      this.publish();
      return;
    }
    this.scanning = true;
    const queue = items.filter(item => item.status !== 'cancelled' && (
      item.session.state === 'running' || Date.parse(item.updatedAt) >= previous
      || Date.parse(item.session.updatedAt) >= previous
    ));
    let incomplete = false;
    const scan = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        try {
          let before: number | undefined;
          while (true) {
            // Start small, since a task often has only one update after a brief interruption.
            const page = await client.listMessagePage(item.id, { limit: before ? 100 : 10, before });
            const last = page.items.at(-1);
            if (!before && last?.requirementId === item.id) preview?.(last);
            this.receive(item.id, page.items);
            const first = page.items[0];
            if (!page.hasMore || !first || first.requirementId !== item.id
              || first.sequence <= (this.receipts.get(item.id)?.read ?? 0) + 1
              || Date.parse(first.createdAt) <= previous || (before && first.sequence >= before)) break;
            before = first.sequence;
          }
        } catch {
          incomplete = true;
        }
      }
    };
    try {
      await Promise.all([scan(), scan()]);
      if (!incomplete) {
        this.checkpoint = now;
        this.publish();
      }
    } finally {
      this.scanning = false;
    }
  }
}

// Include the page containing the first unread message even across a long absence.
export async function loadPhoneConversation(client: Reader, id: string, inbox: PhoneInbox, cancelled: () => boolean) {
  let page = await client.listMessagePage(id);
  let items = page.items;
  if (cancelled()) return page;
  inbox.receive(id, items);
  const firstUnread = inbox.getSnapshot().get(id)?.[0];
  while (!cancelled() && page.hasMore && firstUnread && items[0] && items[0].sequence > firstUnread) {
    const before = items[0].sequence;
    page = await client.listMessagePage(id, { before });
    if (!page.items.length || page.items[0].sequence >= before) break;
    items = [...page.items, ...items];
  }
  return { items, hasMore: page.hasMore };
}
