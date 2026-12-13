// Reading an OpenClaw install into an import plan (docs/port/imports.md; formats under
// What OpenClaw keeps, and where, read from OpenClaw's pinned copy). Everything is read from the import's
// own copy of each file, made as it's read, and only inside OpenClaw's folders; nothing of OpenClaw's is changed or
// run.

import { existsSync } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative as relativeTo } from "node:path";
import { maskSecrets } from "../safety/secrets.ts";
import { scheduleSentence } from "../schedules/describe.ts";
import { defaultMonthlyLimitUsd } from "../schedules/record.ts";
import type { LeftOut } from "./conversations.ts";
import { counted, Gathered, type PlanOptions } from "./gathered.ts";
import { fileChunks } from "./json-stream.ts";
import { memoryLinesOf } from "./memory-lines.ts";
import { keyFromEnvFile, keyLabel, keysInEnvFile, routeOfProvider, secretNameOfKey, type FoundKey, type KeyPlace } from "./keys.ts";
import { openClawConfigPath, readOpenClawConfig, type OpenClawConfig } from "./openclaw-config.ts";
import { jobFromRow, jobsFromFile, scheduleOfJob, type OpenClawJob } from "./openclaw-jobs.ts";
import { apiKeyProfiles, keyFromConfig, keyFromSecretStore, keyFromStoreText, keysInConfig, signInProfiles, storeName } from "./openclaw-keys.ts";
import templateLines from "./openclaw-template-lines.json" with { type: "json" };
import { conversationFromJsonl, conversationsInDatabase } from "./openclaw-transcripts.ts";
import { ledgerKeys, newImportId, stagingFolder, type ImportPlan } from "./plan.ts";
import { at, fingerprintOf, objectOf, openDatabaseCopy, parseJson, parseJson5, plainText, readSourceFile, textOf, type FolderEntry } from "./source-files.ts";

const templates: ReadonlySet<string> = new Set(templateLines.keys);

/** Larger than this, a conversation's file is left (a session full of pictures), said in the report. */
const largestTranscriptBytes = 10_000_000_000;

const expandHome = (path: string) => path.replace(/^~(?=\/|$)/, homedir());

/** OpenClaw's folders: its state (`~/.openclaw`, or `OPENCLAW_STATE_DIR`) and its workspace, as OpenClaw finds them. */
export function findOpenClaw(env: NodeJS.ProcessEnv, home: string, given?: string): Readonly<Record<string, string>> | string {
  if (given) return existsSync(given) ? { state: given, workspace: join(given, "workspace"), settings: join(given, "openclaw.json") } : `There's no folder at ${given}`;
  const base = env["OPENCLAW_HOME"] || home;
  const profile = env["OPENCLAW_PROFILE"] && env["OPENCLAW_PROFILE"] !== "default" ? env["OPENCLAW_PROFILE"] : null;
  const state = env["OPENCLAW_STATE_DIR"]?.replace(/^~(?=\/|$)/, base) || join(base, profile ? `.openclaw-${profile}` : ".openclaw");
  const workspace = env["OPENCLAW_WORKSPACE_DIR"] || join(state, "workspace");
  if (!existsSync(state) && !existsSync(workspace)) return `OpenClaw's folder isn't at ${state}. If it's somewhere else, name it: surehand import openclaw <folder>`;
  return { state, workspace, settings: openClawConfigPath(env, state) };
}

/** Whether a path lies inside a folder, links resolved on both. */
async function liesInside(path: string, folder: string): Promise<boolean> {
  const [real, within] = await Promise.all([realpath(path).catch(() => null), realpath(folder).catch(() => null)]);
  if (!real || !within) return false;
  const inside = relativeTo(within, real);
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
}

export async function planOpenClaw(options: PlanOptions): Promise<ImportPlan> {
  const id = newImportId("openclaw", options.now);
  const state = options.roots["state"]!;
  const settingsPath = options.roots["settings"] ?? join(state, "openclaw.json");
  const config = await readOpenClawConfig(state, settingsPath);
  // The default agent's workspace as the settings name it, as OpenClaw finds it; but a folder the person named is
  // read on its own (a copy's settings can point at the live install), unless the settings' workspace is inside it.
  const named = config ? plainText(defaultAgent(config.value)?.["workspace"]) ?? plainText(at(config.value, ["agents", "defaults", "workspace"])) : null;
  const fromSettings = named ? expandHome(named) : null;
  const useSettings = fromSettings !== null && (!options.given || (await liesInside(fromSettings, options.given)));
  // The plan names folders; the settings file's own path goes with each key found in it.
  const roots = { state, workspace: useSettings ? fromSettings! : options.roots["workspace"]! };
  const gathered = await Gathered.create(options.dataFolder, id, roots, await ledgerKeys(options.dataFolder));
  try {
    await readState(gathered, options, config, settingsPath);
    if (existsSync(roots.workspace)) await readWorkspace(gathered);
    else gathered.leave("OpenClaw's workspace", `it isn't at ${roots.workspace}, so no memory, persona, notes or skills were read`);
  } catch (error) {
    // Nothing half-made is left looking like an import.
    await rm(stagingFolder(options.dataFolder, id), { recursive: true, force: true });
    throw error;
  }
  return { version: 1, id, source: "openclaw", roots, madeAt: options.now.toISOString(), files: gathered.files, items: gathered.items, leftBehind: gathered.leftBehind, alreadyImported: gathered.alreadyImported };
}

/** Files OpenClaw keeps for its own running, archived and left behind, each with why. */
const ownInstructions: Readonly<Record<string, string>> = {
  "AGENTS.md": "OpenClaw's instructions to itself; hubnx Agent has its own",
  "BOOT.md": "what OpenClaw does when it starts; hubnx Agent has its own",
  "BOOTSTRAP.md": "OpenClaw's first-run script",
  "HEARTBEAT.md": "OpenClaw's heartbeat checklist; a hubnx Agent schedule does this, if you set one up",
  "TOOLS.md": "notes about OpenClaw's own tools",
};

async function readWorkspace(gathered: Gathered): Promise<void> {
  for (const file of ["USER.md", "MEMORY.md"] as const) {
    const read = await gathered.read("workspace", file);
    if (read.kind !== "text") continue;
    const lines = memoryLinesOf(read.text, templates);
    for (const candidate of lines.candidates) await gathered.addMemoryLine(file, candidate.line, `${file}, line ${candidate.at}`);
    if (lines.template > 0) gathered.leave(`${lines.template} lines of ${file}`, "OpenClaw's own template text, not something you or it wrote about you");
    if (lines.inCode > 0) gathered.leave(`${counted(lines.inCode, "line")} inside code blocks in ${file}`, "code or examples, not facts; they're in this import's archive");
    if (lines.inTable > 0) gathered.leave(`${counted(lines.inTable, "line")} in tables in ${file}`, "a table's rows aren't one fact each; they're in this import's archive: copy the facts you want into hubnx Agent's memory");
    for (const long of lines.tooLong) gathered.leave(`${file}, line ${long.at}`, `a passage of ${long.characters.toLocaleString("en")} characters, too long for one memory line (it's in this import's archive)`);
  }

  // The persona: SOUL.md and IDENTITY.md as one suggestion, unless both are OpenClaw's untouched templates.
  const persona: string[] = [];
  for (const file of ["SOUL.md", "IDENTITY.md"]) {
    const read = await gathered.read("workspace", file);
    if (read.kind !== "text") continue;
    const lines = memoryLinesOf(read.text, templates);
    if (lines.candidates.length === 0 && lines.tooLong.length === 0) {
      if (lines.template > 0) gathered.leave(file, "OpenClaw's own template, never changed");
      continue;
    }
    persona.push(withoutSettings(read.text).trim());
  }
  if (persona.length > 0) {
    const written = persona.join("\n\n");
    // Masked like everything else an import keeps: a persona is read in every conversation (the second review).
    const text = maskSecrets(written);
    gathered.add("p", {
      from: "SOUL.md and IDENTITY.md",
      becomes: { kind: "persona", text },
      starts: "unticked",
      why: text !== written ? "it held what looks like a key, masked here" : text.length > 4_000 ? `it's ${text.length.toLocaleString("en")} characters, longer than a persona can be (4,000); shorten it from this import's archive` : null,
      ledgerKeys: [`persona:${fingerprintOf(text)}`],
    });
  }

  for (const [file, why] of Object.entries(ownInstructions)) {
    const read = await gathered.read("workspace", file);
    if (read.kind !== "skipped") gathered.leave(file, why);
  }

  const listed = await gathered.listUnder("workspace", "", { deepest: 8, most: 50_000 });
  if (!listed) return;
  const entries = listed.entries;
  const isFile = (entry: FolderEntry) => entry.kind === "file";
  if (entries.some((entry) => entry.relative === "DREAMS.md" || entry.relative.startsWith("memory/dreaming") || entry.relative.startsWith("memory/.dreams"))) {
    gathered.leave("DREAMS.md and OpenClaw's dreaming", "written by OpenClaw's model overnight, not by you");
  }
  // Notes: every Markdown file in memory/, however deep, but dreaming; what OpenClaw imported from elsewhere apart.
  const dreaming = (relative: string) => /^memory\/(?:dreaming|\.dreams)\//.test(relative);
  const notes = entries.filter((entry) => isFile(entry) && /^memory\/.+\.md$/.test(entry.relative) && !dreaming(entry.relative));
  for (const note of notes.filter((entry) => !entry.relative.startsWith("memory/imports/"))) await keepNote(gathered, "notes", note.relative);
  gathered.finishKept("notes", "memory/", (files) => `${counted(files.length, "note")} from OpenClaw's memory folder`);
  for (const note of notes.filter((entry) => entry.relative.startsWith("memory/imports/"))) await keepNote(gathered, "imported-notes", note.relative);
  gathered.finishKept("imported-notes", "memory/imports/", (files) => `${counted(files.length, "note")} OpenClaw brought in from other apps`);
  // Links are named on their own below.
  const otherMemory = entries.filter((entry) => entry.relative.startsWith("memory/") && (entry.kind === "file" || entry.kind === "other") && !dreaming(entry.relative) && !notes.includes(entry));
  if (otherMemory.length > 0) {
    const names = otherMemory.slice(0, 3).map((entry) => entry.relative).join(", ");
    gathered.leave(`${counted(otherMemory.length, "other file")} in memory/ (${names}${otherMemory.length > 3 ? ", …" : ""})`, "not notes hubnx Agent reads: they stay in OpenClaw; copy any you want into hubnx Agent's folder");
  }
  for (const link of entries.filter((entry) => entry.kind === "link" && /^(?:memory|skills|\.agents)(?:\/|$)|^[^/]+\.md$/.test(entry.relative))) gathered.leave(link.relative, "a link to somewhere else, which an import never follows: copy what it points to in if you want it");

  await gathered.readSkills("workspace", ["skills", ".agents/skills"], entries);

  if (entries.some((entry) => entry.relative === ".git")) gathered.leave("the workspace's history (.git)", "OpenClaw's record of edits to these files; it stays there");
  const known = new Set(["USER.md", "MEMORY.md", "SOUL.md", "IDENTITY.md", "DREAMS.md", "memory", "skills", ".agents", ".git", ...Object.keys(ownInstructions)]);
  const others = entries.filter((entry) => !entry.relative.includes("/") && !known.has(entry.relative));
  if (others.length > 0) gathered.leave(`${counted(others.length, "other file or folder", "other files and folders")} in OpenClaw's workspace`, "left where they are: they're work, not memory; copy any you want into hubnx Agent's folder");
  if (listed.cut) gathered.leave("the rest of OpenClaw's workspace", "it holds more than 50,000 files, so only the first were looked at");
}

async function keepNote(gathered: Gathered, group: string, relative: string): Promise<void> {
  const read = await gathered.read("workspace", relative);
  if (read.kind !== "text") return;
  await gathered.keepNote(group, `openclaw/${relative}`, `kept/${group}/${relative.split("/").slice(group === "notes" ? 1 : 2).join("/")}`, read.text);
}

function withoutSettings(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

/** The default agent's entry in the roster (`agents.entries` now, `agents.list` before): marked `default`, else `main`. */
function defaultAgent(config: Record<string, unknown>): Record<string, unknown> | null {
  const entries = objectOf(at(config, ["agents", "entries"]));
  if (entries) {
    const marked = Object.values(entries).map(objectOf).find((entry) => entry?.["default"] === true);
    return marked ?? objectOf(entries["main"]) ?? null;
  }
  const list = at(config, ["agents", "list"]);
  if (Array.isArray(list)) return list.map(objectOf).find((entry) => entry?.["default"] === true) ?? list.map(objectOf).find((entry) => textOf(entry?.["id"]) === "main") ?? null;
  return null;
}

/** The agents' ids and folders inside OpenClaw's folder: from the roster, else each folder in `agents/`. */
async function agentFolders(gathered: Gathered, config: Record<string, unknown>): Promise<{ readonly id: string; readonly folder: string }[]> {
  const state = gathered.roots["state"]!;
  const found = new Map<string, string>();
  for (const [id, value] of Object.entries(objectOf(at(config, ["agents", "entries"])) ?? {})) {
    const folder = plainText(objectOf(value)?.["agentDir"]);
    if (!folder) continue;
    // The settings' folder when it's inside OpenClaw's; else the usual place, since a folder copied or moved keeps its
    // settings' old full paths (the real install's run). Said, so the person knows which was read.
    const usual = join(state, "agents", id, "agent");
    if (existsSync(expandHome(folder)) && (await liesInside(expandHome(folder), state))) found.set(id, expandHome(folder));
    else if (existsSync(usual)) {
      found.set(id, usual);
      gathered.leave(`the agent ${id}'s folder as the settings name it (${folder})`, `it isn't inside OpenClaw's folder, so its usual place there (agents/${id}/agent) was read instead`);
    } else gathered.leave(`the agent ${id}'s folder (${folder})`, "it's outside OpenClaw's folder, so it wasn't read");
  }
  for (const entry of (await gathered.listUnder("state", "agents", { deepest: 1, most: 200 }))?.entries ?? []) {
    if (entry.kind === "folder" && !found.has(entry.relative)) found.set(entry.relative, join(state, "agents", entry.relative, "agent"));
  }
  return [...found].map(([id, folder]) => ({ id, folder }));
}

/** OpenClaw's state: settings, the model, keys, jobs, conversations and managed skills. */
async function readState(gathered: Gathered, options: PlanOptions, config: OpenClawConfig | null, settingsPath: string): Promise<void> {
  const state = gathered.roots["state"]!;
  const keys: FoundKey[] = [];
  const settings = config?.value ?? {};
  for (const file of config?.files ?? []) gathered.files.push({ root: "state", relative: file.relative, bytes: file.bytes, fingerprint: file.fingerprint, kept: "not_copied", note: null });
  for (const problem of config?.problems ?? []) gathered.leave("OpenClaw's settings", problem);
  if (at(settings, ["database", "engine"]) === "postgres") gathered.leave("jobs and conversations", "this OpenClaw keeps them in a PostgreSQL database, which an import doesn't read");

  // The model.
  const model = at(defaultAgent(settings), ["model"]) ?? at(settings, ["agents", "defaults", "model"]);
  const reference = plainText(model) ?? plainText(objectOf(model)?.["primary"]);
  if (reference && reference.includes("/")) {
    const provider = reference.slice(0, reference.indexOf("/"));
    const name = reference.slice(reference.indexOf("/") + 1);
    const route = routeOfProvider(provider);
    if (route) gathered.add("o", { from: "OpenClaw's settings", becomes: { kind: "model", route, model: name }, starts: "unticked", why: null, ledgerKeys: [] });
    else gathered.leave(`the model ${reference}`, provider.startsWith("google") ? "hubnx Agent reaches Gemini through OpenRouter: choose it in hubnx Agent's settings" : `hubnx Agent has no route to ${provider} yet`);
  }

  // Settings hubnx Agent doesn't take, each said.
  for (const [name, value] of Object.entries(objectOf(at(settings, ["mcp", "servers"])) ?? {})) {
    const server = objectOf(value);
    // Named by its program or host only: the rest of its command line or address can hold a key.
    const program = textOf(server?.["command"])?.split(/[\\/]/).at(-1) ?? hostOf(textOf(server?.["url"]));
    gathered.leave(`the tool server ${name}${program ? ` (${program})` : ""}`, "hubnx Agent's tool servers can't reach the network yet, which most need; add it once they can");
  }
  const roster = objectOf(at(settings, ["agents", "entries"]));
  const others = roster ? Object.keys(roster).filter((id) => objectOf(roster[id]) !== defaultAgent(settings)) : [];
  if (others.length > 0) gathered.leave(`the other agents (${others.join(", ")})`, "hubnx Agent has one memory and persona: only the default agent's were read");
  if (plainText(at(settings, ["channels", "telegram", "tokenFile"]))) gathered.leave("the Telegram token file", "an import doesn't read files the settings point to: paste the token into \"surehand telegram connect\"");
  for (const [id, value] of Object.entries(objectOf(at(settings, ["models", "providers"])) ?? {})) {
    const pointer = objectOf(objectOf(value)?.["apiKey"]);
    // A `store` reference is read from OpenClaw's own database; any other is never followed.
    if (pointer && !storeName(pointer)) gathered.leave(`the ${id} key`, `OpenClaw gets it from ${textOf(pointer["source"]) ?? "elsewhere"}, which an import never runs or reads: add it in hubnx Agent's settings`);
  }
  keys.push(...keysInConfig(settings, settingsPath, "OpenClaw's settings", join(state, "state", "openclaw.sqlite")));

  // Keys in `.env`.
  const environment = join(state, ".env");
  const environmentRead = await gathered.readPath(environment, { holdsKeys: true });
  if (environmentRead.kind === "text") keys.push(...keysInEnvFile(environmentRead.text, environment, "OpenClaw's .env file"));

  // Each agent: its sign-in profiles' API keys (files, or its database), and its conversations, kept as they're read.
  const leftOut: LeftOut = new Map();
  let signIns = 0;
  for (const agent of await agentFolders(gathered, settings)) {
    for (const name of ["auth-profiles.json", "auth.json"]) {
      const path = join(agent.folder, name);
      const read = await gathered.readPath(path, { holdsKeys: true });
      if (read.kind !== "text") continue;
      const parsed = parseJson(read.text);
      if ("failed" in parsed) continue;
      for (const profile of apiKeyProfiles(parsed.value)) keys.push({ key: { kind: "model_key", route: profile.route }, place: { kind: "auth_file", path, profile: profile.profile }, from: "OpenClaw's saved sign-ins" });
      signIns += signInProfiles(parsed.value);
    }
    const databasePath = join(agent.folder, "openclaw-agent.sqlite");
    const opened = (await gathered.inside("state", databasePath)) ? await openDatabaseCopy(databasePath, gathered.scratch) : { skipped: "it's reached through a link to somewhere else, which an import never follows" };
    if ("skipped" in opened) {
      if (opened.skipped !== "it isn't there") gathered.leave(relativeTo(state, databasePath), opened.skipped);
      // No database: the older files hold its conversations.
      await conversationFiles(gathered, agent, leftOut);
      continue;
    }
    try {
      gathered.files.push({ root: "state", relative: relativeTo(state, databasePath), bytes: opened.bytes, fingerprint: opened.fingerprint, kept: "not_copied", note: null });
      const store = tableExists(opened.database, "auth_profile_store") ? (opened.database.prepare("SELECT store_json FROM auth_profile_store WHERE store_key = 'primary'").get() as { store_json: string } | undefined) : undefined;
      const parsed = store ? parseJson(store.store_json) : null;
      if (parsed && !("failed" in parsed)) {
        for (const profile of apiKeyProfiles(parsed.value)) keys.push({ key: { kind: "model_key", route: profile.route }, place: { kind: "auth_database", path: databasePath, table: "agent", profile: profile.profile }, from: "OpenClaw's saved sign-ins" });
        signIns += signInProfiles(parsed.value);
      }
      for (const conversation of conversationsInDatabase(opened.database, leftOut)) await gathered.keepConversation(`openclaw/${agent.id}`, conversation);
    } finally {
      await opened.close();
    }
  }
  gathered.finishKept("conversations", "OpenClaw's conversations", (files) => `${counted(files.length, "conversation")} with OpenClaw, ${counted(files.reduce((sum, file) => sum + file.passages, 0), "message")}`);
  for (const [kind, count] of leftOut) gathered.leave(`In the conversations: ${kind} (${count.toLocaleString("en")})`, kind.startsWith("older entries") ? "not read yet (a later hubnx Agent will); they stay in OpenClaw" : "the work between messages, not what was said");

  // The shared state database: the shared sign-in store and the jobs.
  const jobs = new Map<string, OpenClawJob>();
  const statePath = join(state, "state", "openclaw.sqlite");
  const opened = (await gathered.inside("state", statePath)) ? await openDatabaseCopy(statePath, gathered.scratch) : { skipped: "it's reached through a link to somewhere else, which an import never follows" };
  if (!("skipped" in opened)) {
    try {
      gathered.files.push({ root: "state", relative: relativeTo(state, statePath), bytes: opened.bytes, fingerprint: opened.fingerprint, kept: "not_copied", note: null });
      if (tableExists(opened.database, "config_machine_state")) {
        const row = opened.database.prepare("SELECT value_json FROM config_machine_state WHERE state_key = 'authProfiles.store'").get() as { value_json: string } | undefined;
        const parsed = row ? parseJson(row.value_json) : null;
        if (parsed && !("failed" in parsed)) {
          for (const profile of apiKeyProfiles(parsed.value)) keys.push({ key: { kind: "model_key", route: profile.route }, place: { kind: "auth_database", path: statePath, table: "state", profile: profile.profile }, from: "OpenClaw's saved sign-ins" });
          signIns += signInProfiles(parsed.value);
        }
      }
      if (tableExists(opened.database, "cron_jobs")) {
        const declared = new Set((opened.database.prepare("SELECT name FROM pragma_table_info('cron_jobs')").all() as { name: string }[]).map((column) => column.name)).has("declaration_key");
        for (const row of opened.database.prepare(`SELECT job_id, job_json, name, enabled${declared ? ", declaration_key" : ""} FROM cron_jobs ORDER BY sort_order, updated_at`).all() as { job_id: string; job_json: string; name: string; enabled: number; declaration_key?: string | null }[]) {
          const parsed = parseJson(row.job_json);
          const job = "failed" in parsed ? null : jobFromRow(row, parsed.value);
          if (job) jobs.set(job.id, job);
          else gathered.leave(`the job ${row.name}`, "its settings can't be read");
        }
      }
    } finally {
      await opened.close();
    }
  } else if (opened.skipped !== "it isn't there") gathered.leave(relativeTo(state, statePath), opened.skipped);
  const jobsFile = plainText(at(settings, ["cron", "store"]));
  const jobsPath = jobsFile ? expandHome(jobsFile) : join(state, "cron", "jobs.json");
  const jobsRead = await gathered.readPath(jobsPath, { holdsKeys: true });
  if (jobsRead.kind === "text") {
    const parsed = parseJson(jobsRead.text);
    const value = "failed" in parsed ? parseJson5(jobsRead.text) : parsed;
    if ("failed" in value) gathered.leave(relativeTo(state, jobsPath), `it isn't valid (${value.failed}), so its jobs weren't read`);
    else for (const job of jobsFromFile(value.value)) if (!jobs.has(job.id)) jobs.set(job.id, job);
  } else if (jobsRead.kind === "skipped" && jobsRead.reason !== "it isn't there") gathered.leave("OpenClaw's jobs file", jobsRead.reason);
  for (const job of jobs.values()) addJob(gathered, job, options);

  // Sign-ins are named, never taken; so are the channels and hooks hubnx Agent doesn't have (decision 6).
  if (signIns > 0) gathered.leave(counted(signIns, "saved sign-in (a subscription or an account)", "saved sign-ins (subscriptions and accounts)"), 'hubnx Agent never takes another app\'s sign-in: add a key or sign in with "surehand setup"');
  for (const channel of Object.keys(objectOf(at(settings, ["channels"])) ?? {}).filter((name) => name !== "telegram")) {
    gathered.leave(`the ${channel} channel`, channel === "discord" ? "only its bot's token comes over, if you keep it: the person it talks to is paired again in Settings › Discord" : "hubnx Agent talks through Telegram and Discord only, for now");
  }
  const hooks = at(settings, ["hooks"]);
  if ((Array.isArray(hooks) && hooks.length > 0) || (objectOf(hooks) && Object.keys(objectOf(hooks)!).length > 0)) gathered.leave("OpenClaw's hooks", "they run commands when things happen; hubnx Agent never brings them in");

  // Keys: one per route (and one token per chat), the first found where OpenClaw looks first.
  const seen = new Set<string>();
  for (const found of keys) {
    const identity = secretNameOfKey(found.key);
    if (seen.has(identity)) continue;
    seen.add(identity);
    gathered.add("y", { from: found.from, becomes: { kind: "key", key: found.key, label: `${keyLabel(found.key)}, from ${found.from}`, locator: JSON.stringify(found.place) }, starts: "ticked", why: null, ledgerKeys: [] });
  }

  // What else is in OpenClaw's folder: its own workings, named so nothing there goes unmentioned.
  if (existsSync(join(state, "credentials"))) gathered.leave("OpenClaw's saved sign-ins (credentials/)", 'hubnx Agent never takes another app\'s sign-in: add a key or sign in with "surehand setup"');
  const knownState = new Set(["openclaw.json", ".env", "agents", "state", "workspace", "cron", "skills", "credentials"]);
  const stateEntries = ((await gathered.listUnder("state", "", { deepest: 1, most: 1_000 }))?.entries ?? []).filter((entry) => !knownState.has(entry.relative) && !entry.relative.startsWith("workspace-"));
  if (stateEntries.length > 0) gathered.leave(`${counted(stateEntries.length, "other file or folder", "other files and folders")} in OpenClaw's folder (${stateEntries.slice(0, 4).map((entry) => entry.relative).join(", ")}${stateEntries.length > 4 ? ", …" : ""})`, "OpenClaw's own workings (settings backups, seals, temporary files, links to its bundled skills); they stay there");

  // Skills installed into OpenClaw's own folder (from ClawHub, mostly).
  const managed = await gathered.listUnder("state", "skills", { deepest: 8, most: 5_000 });
  if (managed) await gathered.readSkills("state", ["skills"], managed.entries.map((entry) => ({ ...entry, relative: `skills/${entry.relative}` })));
}

function hostOf(url: string | null): string | null {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

/** Conversations from the older `sessions/*.jsonl` files of an agent with no database, each copied, then streamed. */
async function conversationFiles(gathered: Gathered, agent: { readonly id: string; readonly folder: string }, leftOut: LeftOut): Promise<void> {
  const sessions = relativeTo(gathered.roots["state"]!, join(agent.folder, "..", "sessions"));
  const listed = await gathered.listUnder("state", sessions, { deepest: 1, most: 20_000 });
  if (!listed) return;
  if (listed.cut) gathered.leave(`agent ${agent.id}'s conversations past the first 20,000`, "there are more files than an import reads at once; they stay in OpenClaw");
  for (const entry of listed.entries) {
    // A conversation's own file; not its sidecars (trajectories, checkpoints, backups) or archived resets.
    if (entry.kind !== "file" || !/\.jsonl$/.test(entry.relative) || /\.(?:trajectory|checkpoint\.[^.]+)\.jsonl$/.test(entry.relative)) continue;
    const copy = await gathered.copy("state", join(sessions, entry.relative), largestTranscriptBytes);
    if (!copy) continue;
    await gathered.keepConversation(`openclaw/${agent.id}`, await conversationFromJsonl(entry.relative.replace(/\.jsonl$/, ""), fileChunks(copy), leftOut));
  }
}

function addJob(gathered: Gathered, job: OpenClawJob, options: PlanOptions): void {
  const made = scheduleOfJob(job, options.timeZone, options.now);
  if ("leftBehind" in made) {
    gathered.leave(`the job ${job.name}`, made.leftBehind);
    return;
  }
  const sentence = scheduleSentence({ name: job.name, timing: made.timing, zone: made.zone, check: { kind: "always" }, action: made.action, monthlyLimitUsd: defaultMonthlyLimitUsd });
  gathered.add("s", {
    from: `the job ${job.name}`,
    becomes: { kind: "schedule", name: job.name, timing: made.timing, zone: made.zone, action: made.action, sentence },
    starts: job.enabled ? "ticked" : "unticked",
    why: job.enabled ? null : "it was switched off in OpenClaw",
    ledgerKeys: [`schedule:${job.id}:${fingerprintOf(JSON.stringify([made.timing, made.zone, made.action]))}`],
  });
}

function tableExists(database: { prepare(sql: string): { get(...values: unknown[]): unknown } }, name: string): boolean {
  return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/**
 * Keys read again from where they were found, after the person's yes, all at once: each database is copied once, not
 * once per key. Only inside OpenClaw's folder (the settings file itself aside); null for one no longer there.
 */
export async function readOpenClawKeys(plan: ImportPlan, locators: readonly string[], scratch: string): Promise<ReadonlyMap<string, string | null>> {
  const state = plan.roots["state"]!;
  const values = new Map<string, string | null>();
  const places = locators.flatMap((locator) => {
    const parsed = parseJson(locator);
    return "failed" in parsed ? [] : [{ locator, place: parsed.value as KeyPlace }];
  });
  const byDatabase = new Map<string, { locator: string; place: Extract<KeyPlace, { kind: "auth_database" | "secret_store" }> }[]>();
  for (const { locator, place } of places) {
    values.set(locator, null);
    if (place.kind === "config") {
      const config = await readOpenClawConfig(state, place.path);
      values.set(locator, config ? keyFromConfig(config.value, place.keys) : null);
      continue;
    }
    if (!(await liesInside(place.path, state))) continue;
    if (place.kind === "env_file") values.set(locator, await keyFromEnvFile(place.path, place.name));
    else if (place.kind === "auth_file") {
      const read = await readSourceFile(place.path, { largestBytes: 2_000_000 });
      values.set(locator, read.kind === "text" ? keyFromStoreText(read.text, place.profile) : null);
    } else byDatabase.set(place.path, [...(byDatabase.get(place.path) ?? []), { locator, place }]);
  }
  for (const [path, wanted] of byDatabase) {
    const opened = await openDatabaseCopy(path, scratch);
    if ("skipped" in opened) continue;
    try {
      for (const { locator, place } of wanted) {
        if (place.kind === "secret_store") {
          values.set(locator, tableExists(opened.database, "secret_store_entries") ? keyFromSecretStore(opened.database, place.name) : null);
          continue;
        }
        const row = (place.table === "agent" ? opened.database.prepare("SELECT store_json AS json FROM auth_profile_store WHERE store_key = 'primary'") : opened.database.prepare("SELECT value_json AS json FROM config_machine_state WHERE state_key = 'authProfiles.store'")).get() as { json: string } | undefined;
        values.set(locator, row ? keyFromStoreText(row.json, place.profile) : null);
      }
    } finally {
      await opened.close();
    }
  }
  return values;
}
