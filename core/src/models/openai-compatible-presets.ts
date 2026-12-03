// Where each OpenAI-compatible service answers, and its quirks. One entry per service; the person picks
// one and pastes a key (or nothing, for a local runner). A base URL is checked against the service's own
// docs the first time it's used live; `checkedLive` records which have been.

import type { OpenAICompatibleSettings } from "./openai-compatible.ts";

export type OpenAICompatiblePreset = Pick<
  OpenAICompatibleSettings,
  "displayName" | "baseUrl" | "requestCostInUsage" | "webSearch" | "answerFromThinking"
> & {
  readonly needsKey: boolean;
  /** A runner on the person's own computer: its calls cost no money, so the spending cap skips them. */
  readonly runsOnThisComputer: boolean;
  /** The date a live call through this preset last succeeded, or null if none has yet. */
  readonly checkedLive: string | null;
};

export const openAICompatiblePresets = {
  openrouter: {
    displayName: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    requestCostInUsage: true,
    // Its `openrouter:web_search` server tool (beta), the model\'s own search where it has one, Exa\'s otherwise.
    webSearch: true,
    needsKey: true, runsOnThisComputer: false,
    checkedLive: null,
  },
  xai: { displayName: "xAI", baseUrl: "https://api.x.ai/v1", needsKey: true, runsOnThisComputer: false, checkedLive: null },
  deepseek: { displayName: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", needsKey: true, runsOnThisComputer: false, checkedLive: null },
  mistral: { displayName: "Mistral", baseUrl: "https://api.mistral.ai/v1", needsKey: true, runsOnThisComputer: false, checkedLive: null },
  groq: { displayName: "Groq", baseUrl: "https://api.groq.com/openai/v1", needsKey: true, runsOnThisComputer: false, checkedLive: null },
  ollama: { displayName: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", needsKey: false, runsOnThisComputer: true, answerFromThinking: true, checkedLive: "2026-11-13" },
  lmstudio: { displayName: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", needsKey: false, runsOnThisComputer: true, answerFromThinking: true, checkedLive: null },
} as const satisfies Record<string, OpenAICompatiblePreset>;

export type OpenAICompatiblePresetName = keyof typeof openAICompatiblePresets;
