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

export function claudeUsage(raw: Record<string, unknown>): NormalizedAgentEvent['usage'] {
  const models = Object.entries(object(raw.modelUsage) ?? {}).map(([name, value]) => claudeTokens(value, name));
  const snapshot = models.length && models.every((item) => item !== undefined) ? models : undefined;
  const turn = claudeTokens(raw.usage, raw.model ?? (snapshot?.length === 1 ? snapshot[0]?.model : null));
  if (!snapshot && !turn) return;
  return {
    ...(snapshot ? { snapshot } : {}), ...(turn ? { turn } : {}),
    ...(typeof raw.uuid === 'string' && raw.uuid ? { id: raw.uuid } : {}),
  };
}
