// OpenClaw's settings file, `openclaw.json` (JSON5), with its `$include`s (docs/port/imports.md › What OpenClaw
// keeps, and where). Includes are followed as OpenClaw does (a file replaces its object, a list deep-merges in
// order, sibling keys over them, ten levels at most) but only inside the settings file's own folder. `${VAR}` is
// never filled in, and a secret reference is never followed: an import reads what's written, nothing else.

import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { objectOf, parseJson, parseJson5, readSourceFile } from "./source-files.ts";

export type OpenClawConfig = {
  readonly value: Record<string, unknown>;
  /** Every file read, relative to the state folder, so the plan lists each (they can hold keys: never copied). */
  readonly files: readonly { readonly relative: string; readonly bytes: number; readonly fingerprint: string }[];
  readonly problems: readonly string[];
};

const deepestInclude = 10;
const largestConfigBytes = 2_000_000;

/** Reads the settings file and its includes; null when there's none. */
export async function readOpenClawConfig(state: string, path: string): Promise<OpenClawConfig | null> {
  const files: { relative: string; bytes: number; fingerprint: string }[] = [];
  const problems: string[] = [];
  const confined = dirname(path);

  async function load(file: string, depth: number): Promise<Record<string, unknown> | null> {
    const read = await readSourceFile(file, { largestBytes: largestConfigBytes });
    const shown = relative(state, file) || file;
    if (read.kind === "skipped") {
      if (read.reason !== "it isn't there" || depth > 0) problems.push(`${shown}: ${read.reason}`);
      return null;
    }
    if (read.kind === "not_text") {
      problems.push(`${shown}: not UTF-8 text`);
      return null;
    }
    files.push({ relative: shown, bytes: read.bytes, fingerprint: read.fingerprint });
    // Strict JSON first, then JSON5, as OpenClaw reads it.
    const strict = parseJson(read.text);
    const parsed = "failed" in strict ? parseJson5(read.text) : strict;
    if ("failed" in parsed) {
      problems.push(`${shown} isn't valid (${parsed.failed}), so nothing in it was read`);
      return null;
    }
    const value = objectOf(parsed.value);
    if (!value) {
      problems.push(`${shown} isn't a settings object`);
      return null;
    }
    return await expand(value, dirname(file), depth);
  }

  async function expand(value: Record<string, unknown>, folder: string, depth: number): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === "$include") continue;
      const object = objectOf(inner);
      out[key] = object ? await expand(object, folder, depth) : inner;
    }
    const include = value["$include"];
    if (include === undefined) return out;
    if (depth >= deepestInclude) {
      problems.push("settings include each other more than ten levels deep; the deepest weren't read");
      return out;
    }
    const names = typeof include === "string" ? [include] : Array.isArray(include) ? include.filter((name): name is string => typeof name === "string") : [];
    let included: Record<string, unknown> = {};
    for (const name of names) {
      const target = isAbsolute(name) ? name : resolve(folder, name);
      // Compared with links resolved: an include through a linked folder is outside too (the 9a review).
      const [realTarget, realConfined] = await Promise.all([realpath(target).catch(() => null), realpath(confined).catch(() => confined)]);
      const inside = relative(realConfined, realTarget ?? resolve(realConfined, relative(confined, target)));
      if (inside.startsWith("..") || isAbsolute(inside)) {
        problems.push(`an include outside OpenClaw's folder (${name}) wasn't read`);
        continue;
      }
      const loaded = await load(target, depth + 1);
      if (loaded) included = typeof include === "string" ? loaded : merged(included, loaded);
    }
    return merged(included, out);
  }

  const value = await load(path, 0);
  if (value === null && files.length === 0 && problems.length === 0) return null;
  return { value: value ?? {}, files, problems };
}

/** OpenClaw's deep merge: objects merge, lists join, later plain values win. */
function merged(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const before = out[key];
    if (Array.isArray(before) && Array.isArray(value)) out[key] = [...before, ...value];
    else if (objectOf(before) && objectOf(value)) out[key] = merged(before as Record<string, unknown>, value as Record<string, unknown>);
    else out[key] = value;
  }
  return out;
}

/** The settings file's path: `OPENCLAW_CONFIG_PATH`, else `openclaw.json` in the state folder. */
export function openClawConfigPath(env: NodeJS.ProcessEnv, state: string): string {
  return env["OPENCLAW_CONFIG_PATH"] || join(state, "openclaw.json");
}
