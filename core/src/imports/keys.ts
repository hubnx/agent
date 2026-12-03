// Keys another app keeps that hubnx Agent can use (docs/port/imports.md › 7): API keys for a route hubnx Agent has, and a
// Telegram bot token, found by name and read again only after the person's yes. What every source's reader shares;
// each source's own places (OpenClaw's sign-in stores, say) are in its own module.

import type { ModelRoute } from "../models/index.ts";
import type { KeyFound } from "./plan.ts";
import { plainText, readSourceFile } from "./source-files.ts";

/** Each route hubnx Agent has, as other apps name it: provider ids (lower-cased) and environment names. */
export const keyProviders: readonly { readonly route: ModelRoute; readonly ids: readonly string[]; readonly env: readonly string[]; readonly title: string }[] = [
  { route: "anthropic", ids: ["anthropic"], env: ["ANTHROPIC_API_KEY"], title: "Anthropic" },
  { route: "openai", ids: ["openai", "openai-codex"], env: ["OPENAI_API_KEY"], title: "OpenAI" },
  { route: "openrouter", ids: ["openrouter"], env: ["OPENROUTER_API_KEY"], title: "OpenRouter" },
  { route: "xai", ids: ["xai"], env: ["XAI_API_KEY"], title: "xAI" },
  { route: "mistral", ids: ["mistral"], env: ["MISTRAL_API_KEY"], title: "Mistral" },
  { route: "deepseek", ids: ["deepseek"], env: ["DEEPSEEK_API_KEY"], title: "DeepSeek" },
  { route: "groq", ids: ["groq"], env: ["GROQ_API_KEY"], title: "Groq" },
];

export function routeOfProvider(id: string): ModelRoute | null {
  const lower = id.toLowerCase();
  if (lower === "ollama") return "ollama";
  return keyProviders.find((provider) => provider.ids.includes(lower))?.route ?? null;
}

export function keyLabel(key: KeyFound): string {
  return key.kind === "telegram_token" ? "Your Telegram bot's token" : `Your ${keyProviders.find((provider) => provider.route === key.route)?.title ?? key.route} API key`;
}

/** Where a key was found, in the reader's own terms: kept in the plan instead of the key. */
export type KeyPlace =
  | { readonly kind: "env_file"; readonly path: string; readonly name: string }
  | { readonly kind: "config"; readonly path: string; readonly keys: readonly string[] }
  | { readonly kind: "auth_file"; readonly path: string; readonly profile: string }
  | { readonly kind: "auth_database"; readonly path: string; readonly table: "agent" | "state"; readonly profile: string }
  /** An entry of OpenClaw's own secret store (a table of its state database) a `store` reference names. */
  | { readonly kind: "secret_store"; readonly path: string; readonly name: string };

export type FoundKey = { readonly key: KeyFound; readonly place: KeyPlace; readonly from: string };

/** `NAME=value` lines (`export` allowed, quotes removed, comments skipped): the names and values. */
export function envFileValues(text: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    if (!values.has(match[1]!)) values.set(match[1]!, value);
  }
  return values;
}

/** Keys an `.env` file names, by environment name. */
export function keysInEnvFile(text: string, path: string, from: string): FoundKey[] {
  const values = envFileValues(text);
  const found: FoundKey[] = [];
  for (const provider of keyProviders) {
    const name = provider.env.find((each) => plainText(values.get(each)) !== null);
    if (name) found.push({ key: { kind: "model_key", route: provider.route }, place: { kind: "env_file", path, name }, from });
  }
  if (plainText(values.get("TELEGRAM_BOT_TOKEN")) !== null) found.push({ key: { kind: "telegram_token" }, place: { kind: "env_file", path, name: "TELEGRAM_BOT_TOKEN" }, from });
  return found;
}

/** A key in an `.env` file, read again after the yes; null when it's no longer there. */
export async function keyFromEnvFile(path: string, name: string): Promise<string | null> {
  const read = await readSourceFile(path, { largestBytes: 1_000_000 });
  return read.kind === "text" ? plainText(envFileValues(read.text).get(name)) : null;
}
