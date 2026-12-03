// Reading a Hermes Agent install into an import plan (docs/port/imports.md › 11, 9c). The layout, as OpenClaw's own
// Hermes importer reads it (extensions/migrate-hermes in OpenClaw's pinned copy, read as data):
// - `~/.hermes`, or `HERMES_HOME`, and the profile `active_profile` names (`profiles/<name>/`);
// - `SOUL.md` (the persona), `AGENTS.md` (Hermes's instructions to itself);
// - `memories/MEMORY.md` and `memories/USER.md`, entries split by lines of "§";
// - `skills/<category>/<name>/SKILL.md`;
// - `.env` (keys by their usual names), `config.yaml` (the model, `mcp_servers`);
// - sign-ins in `auth.json`, encrypted keys in `vault/`, jobs in `cron/`, conversations in `sessions/` and `state.db`.
// Jobs and conversations are named and left: their formats aren't pinned down yet (OpenClaw's importer only archives
// them too).

import { existsSync, lstatSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative as relativeTo } from "node:path";
import { maskSecrets } from "../safety/secrets.ts";
import { counted, Gathered, type PlanOptions } from "./gathered.ts";
import { keyFromEnvFile, keyLabel, keysInEnvFile, routeOfProvider, type KeyPlace } from "./keys.ts";
import { ledgerKeys, newImportId, stagingFolder, type ImportPlan } from "./plan.ts";
import { at, fingerprintOf, objectOf, parseJson, parseYaml, plainText, readSmallTextSync } from "./source-files.ts";

const profileName = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Folders inside a skill tree that are tooling, not skills (migrate-hermes/skills.ts:18-33). */
const hermesSkipped = new Set([".git", ".github", ".venv", "venv", "node_modules", "site-packages", "__pycache__", ".tox", ".nox", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);

/** Hermes's folder, as Hermes finds it: `HERMES_HOME` (a profile's own folder, or the root), else `~/.hermes`; then the active profile. */
export function findHermes(env: NodeJS.ProcessEnv, home: string, given?: string): Readonly<Record<string, string>> | string {
  if (given) return existsSync(given) ? { hermes: given } : `There's no folder at ${given}`;
  const configured = env["HERMES_HOME"]?.trim();
  if (configured && basename(dirname(configured)) === "profiles") return existsSync(configured) ? { hermes: configured } : `Hermes's folder isn't at ${configured}`;
  const root = configured || join(home, ".hermes");
  if (!existsSync(root)) return `Hermes's folder isn't at ${root}. If it's somewhere else, name it: surehand import hermes <folder>`;
  // Read as any import reads: no link, no pipe, a few bytes at most (the 9c review: a pipe hung it).
  const active = readSmallTextSync(join(root, "active_profile"), 1_000)?.trim() ?? null;
  if (!active || active === "default" || !profileName.test(active)) return { hermes: root };
  const profile = join(root, "profiles", active);
  const info = lstatOrNull(profile);
  if (!info) return { hermes: root };
  // A profile that is a link would make somewhere else the import's root, a key file included (the 9c review).
  if (info.isSymbolicLink()) return `Hermes's active profile (${active}) is a link to somewhere else, which an import never follows. Name the folder it points to if it's yours: surehand import hermes <folder>`;
  return info.isDirectory() ? { hermes: profile } : { hermes: root };
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Hermes's memory entries, separated by a line of "§", each as one line; empty ones (two separators) dropped. */
function entriesOf(text: string): string[] {
  return text
    .split(/\r?\n\s*§\s*(?:\r?\n|$)/)
    .map((entry) => entry.replace(/\s+/g, " ").trim())
    .filter((entry) => entry !== "");
}

/** Folders and files Hermes keeps for its own running, each named with why it stays. */
const ownThings: readonly { readonly name: string; readonly what: string; readonly why: string }[] = [
  { name: "AGENTS.md", what: "AGENTS.md", why: "Hermes's instructions to itself; hubnx Agent has its own" },
  { name: "auth.json", what: "Hermes's saved sign-ins", why: "hubnx Agent never takes another app's sign-in: add a key or sign in in hubnx Agent's settings" },
  { name: "vault", what: "Hermes's encrypted keys", why: "an import never decrypts another app's keys" },
  { name: "mcp-tokens", what: "Hermes's tool servers' sign-ins", why: "hubnx Agent never takes another app's sign-in" },
  { name: "cron", what: "Hermes's scheduled jobs", why: "not read yet: set them up again in hubnx Agent, in words" },
  { name: "sessions", what: "Hermes's past conversations", why: "not read yet; they stay in Hermes" },
  { name: "state.db", what: "Hermes's conversation database", why: "not read yet; it stays in Hermes" },
];

export async function planHermes(options: PlanOptions): Promise<ImportPlan> {
  const id = newImportId("hermes", options.now);
  const roots = { hermes: options.roots["hermes"]! };
  const gathered = await Gathered.create(options.dataFolder, id, roots, await ledgerKeys(options.dataFolder));
  try {
    await readHermes(gathered);
  } catch (error) {
    await rm(stagingFolder(options.dataFolder, id), { recursive: true, force: true });
    throw error;
  }
  return { version: 1, id, source: "hermes", roots, madeAt: options.now.toISOString(), files: gathered.files, items: gathered.items, leftBehind: gathered.leftBehind, alreadyImported: gathered.alreadyImported };
}

async function readHermes(gathered: Gathered): Promise<void> {
  const root = gathered.roots["hermes"]!;

  // The persona.
  const soul = await gathered.read("hermes", "SOUL.md");
  if (soul.kind === "text" && soul.text.trim() !== "") {
    const text = maskSecrets(soul.text.trim());
    gathered.add("p", {
      from: "SOUL.md",
      becomes: { kind: "persona", text },
      starts: "unticked",
      why: text !== soul.text.trim() ? "it held what looks like a key, masked here" : text.length > 4_000 ? `it's ${text.length.toLocaleString("en")} characters, longer than a persona can be (4,000); shorten it from this import's archive` : null,
      ledgerKeys: [`persona:${fingerprintOf(text)}`],
    });
  }

  // Memory: facts in MEMORY.md, the person in USER.md, one entry a line.
  for (const [file, into] of [["MEMORY.md", "MEMORY.md"], ["USER.md", "USER.md"]] as const) {
    const read = await gathered.read("hermes", `memories/${file}`);
    if (read.kind !== "text") continue;
    for (const [index, entry] of entriesOf(read.text).entries()) {
      const where = `memories/${file}, entry ${index + 1}`;
      if (entry.length > 500) gathered.leave(where, `a passage of ${entry.length.toLocaleString("en")} characters, too long for one memory line (it's in this import's archive)`);
      // Every entry is named, an emoji-only one too: numbering stays Hermes's own (the 9c review).
      else if (!/[\p{L}\p{N}]/u.test(entry)) gathered.leave(where, `"${entry}" has no words in it, so it isn't a memory line (it's in this import's archive)`);
      else await gathered.addMemoryLine(into, entry, where);
    }
  }

  // Skills, by category, found at any depth; not those Hermes keeps aside, as its own importer leaves them
  // (extensions/migrate-hermes/skills.ts:18-59 in OpenClaw's pinned copy).
  const skills = await gathered.listUnder("hermes", "skills", { deepest: 8, most: 5_000 });
  if (skills) {
    const activeOrg = readSmallTextSync(join(root, "skills", "_org", ".active_org"), 1_000)?.trim() ?? null;
    const asideReason = (relative: string): string | null => {
      const parts = relative.split("/");
      if (parts.includes(".hub")) return "skills Hermes put aside (its hub's quarantine of skills that failed its own check)";
      if (parts.includes(".archive")) return "skills Hermes archived";
      if (parts[0] === "_org" && parts.length > 1 && parts[1] !== activeOrg && parts[1] !== ".active_org") return `skills of an organisation that isn't active in Hermes (${parts[1]})`;
      if (parts.some((part) => hermesSkipped.has(part))) return null;
      return "";
    };
    const aside = new Map<string, number>();
    const kept = skills.entries.filter((entry) => {
      const reason = asideReason(entry.relative);
      if (reason) aside.set(reason, (aside.get(reason) ?? 0) + (entry.kind === "file" && basename(entry.relative) === "SKILL.md" ? 1 : 0));
      return reason === "";
    });
    for (const [reason, count] of aside) if (count > 0) gathered.leave(`${counted(count, "skill")}: ${reason}`, "Hermes keeps them out of use; they stay there");
    await gathered.readSkills("hermes", ["skills"], kept.map((entry) => ({ ...entry, relative: `skills/${entry.relative}` })));
    if (skills.cut) gathered.leave("the rest of Hermes's skills", "there are more than 5,000 files, so only the first were looked at");
  }

  // Keys in `.env`, by their usual names.
  const environment = join(root, ".env");
  const keys = await gathered.readPath(environment, { holdsKeys: true });
  if (keys.kind === "text") {
    for (const found of keysInEnvFile(keys.text, environment, "Hermes's .env file")) {
      gathered.add("y", { from: found.from, becomes: { kind: "key", key: found.key, label: `${keyLabel(found.key)}, from ${found.from}`, locator: JSON.stringify(found.place) }, starts: "ticked", why: null, ledgerKeys: [] });
    }
  }

  // The settings: the model, and tool servers named.
  const settings = await gathered.read("hermes", "config.yaml", { holdsKeys: true });
  if (settings.kind === "text") {
    const parsed = parseYaml(settings.text);
    if ("failed" in parsed) gathered.leave("config.yaml", `it isn't valid (${parsed.failed}), so the model and tool servers weren't read`);
    else readSettings(gathered, objectOf(parsed.value) ?? {});
  }

  const listed = await gathered.listUnder("hermes", "", { deepest: 1, most: 1_000 });
  const present = new Set((listed?.entries ?? []).map((entry) => entry.relative));
  for (const thing of ownThings) if (present.has(thing.name)) gathered.leave(thing.what, thing.why);
  // Other profiles are other people or uses: named, each imported on its own if wanted.
  const profiles = ((await gathered.listUnder("hermes", "profiles", { deepest: 1, most: 200 }))?.entries ?? []).filter((entry) => entry.kind === "folder").map((entry) => entry.relative);
  if (profiles.length > 0) gathered.leave(`Hermes's other profiles (${profiles.join(", ")})`, "only one profile is imported at a time: choose another's folder to bring it in");
  if (root.split("/").at(-2) === "profiles") gathered.leave("Hermes's other profiles, its default one included", `only the active profile (${basename(root)}) was read: name another's folder to bring it in`);
  const known = new Set(["SOUL.md", "memories", "skills", ".env", "config.yaml", "active_profile", "profiles", ...ownThings.map((thing) => thing.name)]);
  const others = (listed?.entries ?? []).filter((entry) => !known.has(entry.relative));
  if (others.length > 0) gathered.leave(`${counted(others.length, "other file or folder", "other files and folders")} in Hermes's folder (${others.slice(0, 3).map((entry) => entry.relative).join(", ")}${others.length > 3 ? ", …" : ""})`, "Hermes's own workings (logs, plugins, caches); they stay in Hermes");
}

/** Hermes's own names for providers hubnx Agent has routes to (`HERMES_PROVIDER_ALIASES`, migrate-hermes/model.ts:25-70). */
const hermesAliases: Readonly<Record<string, string>> = { claude: "anthropic", "claude-code": "anthropic", "openai-api": "openai", "openai-codex": "openai", grok: "xai", "x-ai": "xai", "x.ai": "xai", "x-ai-oauth": "xai", "xai-oauth": "xai", "grok-oauth": "xai", "xai-grok-oauth": "xai" };

/**
 * The model as Hermes names it, read as Hermes joins provider and model (`joinHermesProviderModel`,
 * migrate-hermes/model.ts:270-299): a named provider wins over the text before a slash, so
 * `{default: "anthropic/claude-opus-4.6", provider: "openrouter"}` is OpenRouter's "anthropic/claude-opus-4.6".
 */
function readSettings(gathered: Gathered, settings: Record<string, unknown>): void {
  const model = settings["model"];
  const reference = plainText(model) ?? plainText(at(model, ["default"])) ?? plainText(at(model, ["model"])) ?? plainText(settings["default_model"]) ?? plainText(settings["model_name"]);
  const given = plainText(at(model, ["provider"])) ?? plainText(settings["provider"]);
  if (reference) {
    const alias = (name: string) => hermesAliases[name.trim().toLowerCase()] ?? name.trim().toLowerCase();
    const slash = reference.indexOf("/");
    const named = given && given.trim().toLowerCase() !== "auto" ? alias(given) : null;
    const provider = named ?? (slash > 0 ? alias(reference.slice(0, slash)) : null);
    const route = provider ? routeOfProvider(provider) : null;
    // OpenRouter's model names keep their maker ("anthropic/…"); any other route drops its own name in front.
    const name = route === "openrouter" ? reference.replace(/^openrouter\//, "") : slash > 0 && alias(reference.slice(0, slash)) === provider ? reference.slice(slash + 1) : reference;
    if (route) gathered.add("o", { from: "Hermes's settings", becomes: { kind: "model", route, model: name }, starts: "unticked", why: null, ledgerKeys: [] });
    else gathered.leave(`the model ${reference}`, provider ? `hubnx Agent has no route to ${provider} yet` : "its provider isn't named");
  }
  for (const [name, value] of Object.entries(objectOf(settings["mcp_servers"]) ?? {})) {
    const program = plainText(objectOf(value)?.["command"])?.split(/[\\/]/).at(-1) ?? null;
    gathered.leave(`the tool server ${name}${program ? ` (${program})` : ""}`, "hubnx Agent's tool servers can't reach the network yet, which most need; add it once they can");
  }
}

/** Keys read again from Hermes's `.env` after the person's yes, only inside Hermes's folder. */
export async function readHermesKeys(plan: ImportPlan, locators: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  const root = plan.roots["hermes"]!;
  const values = new Map<string, string | null>();
  for (const locator of locators) {
    const parsed = parseJson(locator);
    const place = "failed" in parsed ? null : (parsed.value as KeyPlace);
    const inside = place ? relativeTo(root, place.path) : "..";
    values.set(locator, place?.kind === "env_file" && !inside.startsWith("..") && !isAbsolute(inside) ? await keyFromEnvFile(place.path, place.name) : null);
  }
  return values;
}
