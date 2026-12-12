import type { ProviderQuota, UsageProvider } from '../core/types.js';
import type { ReadQuota } from './adapters/quota.js';

export class QuotaService {
  readonly #controller = new AbortController();
  #cached: ProviderQuota[] = [];
  #expires = 0;
  #pending: Promise<ProviderQuota[]> | null = null;

  constructor(private readonly read: ReadQuota) {}

  get(refresh = false): Promise<ProviderQuota[]> {
    if (this.#pending) return this.#pending;
    if (!refresh && Date.now() < this.#expires) return Promise.resolve(this.#cached);
    this.#pending = Promise.all([this.load('codex'), this.load('claude-code')]).then((quotas) => {
      this.#cached = quotas;
      this.#expires = Date.now() + 60_000;
      return quotas;
    }).finally(() => { this.#pending = null; });
    return this.#pending;
  }

  stop(): void {
    this.#controller.abort();
  }

  private async load(provider: UsageProvider): Promise<ProviderQuota> {
    try {
      const windows = await this.read(provider, this.#controller.signal);
      if (windows.length) return { provider, windows, status: 'available', refreshedAt: new Date().toISOString() };
    } catch {
      const last = this.#cached.find((item) => item.provider === provider);
      if (last?.windows.length) return { ...last, status: 'stale' };
    }
    return { provider, windows: [], status: 'unavailable', refreshedAt: null };
  }
}
