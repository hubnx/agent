// Every source an import reads from, by name: how it's found, how its plan is made, how a key is read again.
// A new source is one reader module and one line here.

import { findChatgptExport, planChatgpt } from "./chatgpt.ts";
import type { PlanOptions } from "./gathered.ts";
import { findHermes, planHermes, readHermesKeys } from "./hermes.ts";
import { findClaudeCode, planClaudeCode } from "./claude-code.ts";
import { findPastedMemory, planPastedMemory } from "./memory-paste.ts";
import { findOpenClaw, planOpenClaw, readOpenClawKeys } from "./openclaw.ts";
import type { ImportPlan, SourceName } from "./plan.ts";
import { sourceTitles } from "./plan.ts";

export type ImportSource = {
  readonly title: string;
  /** The source's folders on this computer (or the one the person named); a sentence when it can't be found. */
  find(env: NodeJS.ProcessEnv, home: string, given?: string): Readonly<Record<string, string>> | string;
  plan(options: PlanOptions): Promise<ImportPlan>;
  /** Keys read again after the person's yes, all at once (a database is copied once); `scratch` holds copies. */
  readKeys(plan: ImportPlan, locators: readonly string[], scratch: string): Promise<ReadonlyMap<string, string | null>>;
};

export const importSources: Readonly<Record<SourceName, ImportSource>> = {
  openclaw: { title: sourceTitles.openclaw, find: findOpenClaw, plan: planOpenClaw, readKeys: readOpenClawKeys },
  hermes: { title: sourceTitles.hermes, find: findHermes, plan: planHermes, readKeys: readHermesKeys },
  // Claude Code's keys are its sign-in, never taken.
  claude_code: { title: sourceTitles.claude_code, find: findClaudeCode, plan: planClaudeCode, readKeys: async () => new Map() },
  // An export and a pasted answer hold no keys.
  chatgpt: { title: sourceTitles.chatgpt, find: findChatgptExport, plan: planChatgpt, readKeys: async () => new Map() },
  memory: { title: sourceTitles.memory, find: findPastedMemory, plan: planPastedMemory, readKeys: async () => new Map() },
};

export type { PlanOptions };
