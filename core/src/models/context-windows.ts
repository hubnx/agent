// How many tokens each model can read at once, which decides when a session is compacted
// (core/src/agent/compaction.ts). Only figures with a source are listed. Any other model gets the default
// below: compacting too early costs one extra summary call, compacting too late fails the request.

import { contextTokensFor } from "./choices.ts";
import type { ModelRoute } from "./routes.ts";

const defaultWindow = 128_000;

// Anthropic: its API reference's model table (the `claude-api` skill, cached 2026-10-06).
// xAI: https://docs.x.ai/developers/models, read 2026-11-13. DeepSeek: its pricing page, read 2026-11-13.
const windows: Partial<Record<ModelRoute, Readonly<Record<string, number>>>> = {
  anthropic: {
    "claude-fable-5-1": 1_000_000,
    "claude-fable-5": 1_000_000,
    "claude-opus-5-5": 1_000_000,
    "claude-opus-5": 1_000_000,
    "claude-opus-4-8": 1_000_000,
    "claude-opus-4-7": 1_000_000,
    "claude-opus-4-6": 1_000_000,
    "claude-sonnet-5-5": 1_000_000,
    "claude-sonnet-5": 1_000_000,
    "claude-sonnet-4-6": 1_000_000,
    "claude-haiku-5-5": 1_000_000,
    "claude-haiku-4-5-20251001": 200_000,
  },
  xai: {
    "grok-4.7": 500_000,
    "grok-4.6": 500_000,
    "grok-4.5": 500_000,
    "grok-4.3": 1_000_000,
    "grok-4.20-0309-reasoning": 1_000_000,
    "grok-4.20-0309-non-reasoning": 1_000_000,
  },
  deepseek: { "deepseek-v4-pro": 1_000_000, "deepseek-flash": 1_000_000 },
};

export function contextWindowOf(route: ModelRoute, model: string): { readonly tokens: number; readonly known: boolean } {
  // Ollama and LM Studio run at the context hubnx Agent sets (ollama.ts, lm-studio.ts), not the model's own: compaction
  // must fit that (models 5).
  if (route === "ollama" || route === "lmstudio") return { tokens: contextTokensFor(model), known: true };
  const list = windows[route];
  const tokens = list && Object.hasOwn(list, model) ? list[model] : undefined;
  return tokens === undefined ? { tokens: defaultWindow, known: false } : { tokens, known: true };
}
