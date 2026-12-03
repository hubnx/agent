// A name for the person's assistant they already gave another one (v1-step3.md › 3b, "Your assistant"): OpenClaw's
// IDENTITY.md keeps it as a "- Name: …" line. Only ever a suggestion Settings shows ("From OpenClaw: “Jarvis” · Use
// it"), never put in place by itself. Read as an import reads: no link followed, a few kilobytes at most. Hermes keeps
// no name; its persona is a SOUL.md the import already offers.
import { join } from "node:path";
import { maskSecrets } from "../safety/secrets.ts";
import { findHermes } from "./hermes.ts";
import { findOpenClaw } from "./openclaw.ts";
import { readSmallTextSync } from "./source-files.ts";

export function openClawName(env: NodeJS.ProcessEnv, home: string, given?: string): string | null {
  const found = findOpenClaw(env, home, given);
  if (typeof found === "string" || !found["workspace"]) return null;
  const text = readSmallTextSync(join(found["workspace"], "IDENTITY.md"), 20_000);
  if (text === null) return null;
  // "- **Name:** Jarvis" or "- Name: Jarvis"; the template's "(pick something you like)" is no name.
  // The colon is required, so "- Named after my dog" is no name (step 3's review, core 14).
  const line = /^\s*[-*]\s*\**\s*name\s*(?::\s*\**|\**\s*:)\s*(.*)$/im.exec(text)?.[1] ?? "";
  const name = line.replace(/\*+/g, "").replace(/_?\([^)]*\)_?/g, "").trim();
  return name === "" || Array.from(name).length > 40 || /[\r\n\t]/.test(name) ? null : name;
}

/**
 * Hermes's persona, its SOUL.md, offered in Settings › Your assistant as a suggestion (v1-step4.md › 4b): Hermes keeps
 * no name, and its persona is what a person would bring over. Masked like everything an import keeps; null when
 * there's none.
 */
export function hermesPersona(env: NodeJS.ProcessEnv, home: string, given?: string): string | null {
  const found = findHermes(env, home, given);
  if (typeof found === "string" || !found["hermes"]) return null;
  const text = readSmallTextSync(join(found["hermes"], "SOUL.md"), 20_000);
  const persona = text === null ? "" : maskSecrets(text).trim();
  return persona === "" ? null : persona;
}
