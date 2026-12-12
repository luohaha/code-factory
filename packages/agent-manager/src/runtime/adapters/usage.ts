import type { ModelTokens } from '../../core/types.js';
import type { NormalizedAgentEvent } from './types.js';

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function modelName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && value.length <= 200 ? value.trim() : null;
}

export function codexUsage(value: unknown, model: unknown): NormalizedAgentEvent['usage'] {
  const usage = object(value);
  const input = usage?.inputTokens ?? usage?.input_tokens;
  const output = usage?.outputTokens ?? usage?.output_tokens;
  const cached = usage?.cachedInputTokens ?? usage?.cached_input_tokens;
  if (!count(input) || !count(output)) return;
  return { snapshot: [{ model: modelName(model), input, output, cached: count(cached) && cached <= input ? cached : null }] };
}

function claudeTokens(value: unknown, model: unknown): ModelTokens | undefined {
  const usage = object(value);
  const input = usage?.inputTokens ?? usage?.input_tokens;
  const output = usage?.outputTokens ?? usage?.output_tokens;
  const read = usage?.cacheReadInputTokens ?? usage?.cache_read_input_tokens;
  const write = usage?.cacheCreationInputTokens ?? usage?.cache_creation_input_tokens ?? 0;
  if (!count(input) || !count(output) || !count(write) || (read !== undefined && !count(read))) return;
  const combined = input + (read ?? 0) + write;
  if (!count(combined)) return;
  return { model: modelName(model), input: combined, output, cached: read ?? null };
}

function claudeModelCounts(value: unknown): ModelTokens[] | undefined {
  const entries = object(value);
  if (!entries) return;
  const models = Object.entries(entries).map(([name, usage]) => claudeTokens(usage, name));
  return models.every((item) => item !== undefined) ? models : undefined;
}

export function claudeUsage(raw: Record<string, unknown>): NormalizedAgentEvent['usage'] {
  // An explicit empty increment map means no new tokens, even if session totals are present.
  const increments = claudeModelCounts(raw.model_usage_since_last_result);
  const models = claudeModelCounts(raw.modelUsage);
  const snapshot = models?.length ? models : undefined;
  const turn = claudeTokens(raw.usage, raw.model ?? (snapshot?.length === 1 ? snapshot[0]?.model : null));
  if (!increments && !snapshot && !turn) return;
  return {
    ...(increments ? { increments } : {}),
    ...(snapshot ? { snapshot } : {}), ...(turn ? { turn } : {}),
    ...(typeof raw.uuid === 'string' && raw.uuid ? { id: raw.uuid } : {}),
  };
}
