// Applying an import exactly as the person ticked it, and undoing it (docs/port/imports.md › 2, 9, 10). hubnx Agent's
// memory is backed up first; nothing of hubnx Agent's is overwritten except the persona, and that only when ticked.
// Every step can run again: an apply that crashed halfway is applied again from the start, and each step skips what
// it finds already done (a line already in memory, a schedule already defined, a skill already installed).

import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { addLines, readMemory, restoreMemoryFile, roomLeft, writePersonaOwn, type MemoryFileName } from "../memory/files.ts";
import type { ModelRoute } from "../models/index.ts";
import { maskSecrets } from "../safety/secrets.ts";
import { describeWhen } from "../schedules/timing.ts";
import { defaultMonthlyLimitUsd, readSchedulesNow, scheduleStore, type ScheduleDefinition } from "../schedules/record.ts";
import type { Folders } from "../tools/folders.ts";
import { installSkill, installedSkills, readSkillSource, removeSkill } from "../tools/skills.ts";
import { outcomesView } from "./preview.ts";
import { covered, earlierParts, importFolder, importsFolder, ledgerKeys, normalLine, readPlan, sourceTitles, type Becomes, type ImportItem, type ImportPlan, type KeptFile, type KeyFound } from "./plan.ts";
import { indexKept, removeIndex } from "./search.ts";
import { writePrivate } from "./source-files.ts";

export type ApplyOptions = {
  readonly dataFolder: string;
  readonly folders: Folders;
  readonly id: string;
  /** The ids the person left ticked in the preview. */
  readonly ticked: ReadonlySet<string>;
  /** Reads the ticked keys again from the source, all at once; null for one that's gone. The source's reader provides it. */
  readonly readKeys: (locators: readonly string[]) => Promise<ReadonlyMap<string, string | null>>;
  /** The caller asks the person once more about this key and keeps it; says what happened. */
  readonly keepKey: (key: KeyFound, label: string, value: string) => Promise<"kept" | "declined" | "already_kept">;
  readonly setModel: (route: ModelRoute, model: string) => Promise<void>;
  readonly now?: () => Date;
  /** The person's zone, for when an import was applied or undone: "today at 8:22 PM". */
  readonly timeZone?: string;
};

export type ItemOutcome = { readonly id: string; readonly kind: Becomes["kind"]; readonly what: string; readonly outcome: "brought_in" | "already_there" | "not_brought_in"; readonly detail: string | null };

type Applied = {
  readonly at: string;
  readonly ticked: readonly string[];
  /** Each memory file as it was before, and its fingerprint after, so undo restores only what's unchanged since. */
  readonly memory: readonly { readonly file: MemoryFileName; readonly existed: boolean; readonly after: string }[];
  /** Each schedule set up, with its definition's fingerprint: undo removes only one still as it came. */
  readonly schedules: readonly { readonly id: string; readonly definition: string }[];
  readonly skills: readonly { readonly name: string; readonly fingerprint: string }[];
  readonly outcomes: readonly ItemOutcome[];
};

const backupFolder = (dataFolder: string, id: string) => join(dataFolder, "backups", `import-${id}`);

async function readJsonFile<T>(path: string): Promise<T | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  return text === null ? null : (JSON.parse(text) as T);
}

/** A schedule's id from its import and item, so an apply run again defines the same schedule, not a second one. */
function scheduleIdFor(plan: ImportPlan, item: ImportItem): string {
  return createHash("sha256").update(`${plan.id}:${item.id}`).digest("hex").slice(0, 8);
}

/** A name not used by another schedule: "Morning briefing (from OpenClaw)", then with a number. */
function freeName(wanted: string, used: Set<string>, source: string): string {
  let name = wanted;
  for (let attempt = 1; used.has(name.toLowerCase()); attempt++) name = attempt === 1 ? `${wanted} (from ${source})` : `${wanted} (from ${source}, ${attempt})`;
  used.add(name.toLowerCase());
  return name;
}

function whatOf(item: ImportItem): string {
  const becomes = item.becomes;
  switch (becomes.kind) {
    case "memory_line":
      return `${becomes.file}: ${becomes.line}`;
    case "persona":
      return "the persona";
    case "skill":
      return `the skill “${becomes.name}”`;
    case "schedule":
      return `the schedule “${becomes.name}”`;
    case "kept_files":
      return becomes.label;
    case "model":
      return `the model ${becomes.model}`;
    case "key":
      return becomes.label;
  }
}

/** Applies the plan as ticked; the outcome of each ticked item, also written to the import's `report.md`. */
export async function applyImport(options: ApplyOptions): Promise<readonly ItemOutcome[]> {
  const { dataFolder, id } = options;
  const now = options.now ?? (() => new Date());
  const plan = await readPlan(dataFolder, id);
  const folder = importFolder(dataFolder, id);
  const undone = await readJsonFile<{ at: string }>(join(folder, "undone.json"));
  const when = (at: string) => describeWhen(new Date(at), options.timeZone ?? "UTC", now());
  if (undone) throw new Error(`This import was undone ${when(undone.at)}. To bring it in again, make a new preview ("surehand import ${plan.source}").`);
  const done = await readJsonFile<Applied>(join(folder, "applied.json"));
  if (done) throw new Error(`This import was applied ${when(done.at)}. To bring it in again, undo it first ("surehand import undo ${id}").`);
  const unknown = [...options.ticked].filter((ticked) => !plan.items.some((item) => item.id === ticked));
  if (unknown.length > 0) throw new Error(`These aren't in the import: ${unknown.join(", ")}`);

  const outcomes: ItemOutcome[] = [];
  const outcome = (item: ImportItem, result: ItemOutcome["outcome"], detail: string | null = null) => outcomes.push({ id: item.id, kind: item.becomes.kind, what: whatOf(item), outcome: result, detail });

  // What other imports brought in since this preview was made (another preview of the same app, applied first)
  // is left out now, not brought in twice (the 9a review). This import's own keys don't count: a run cut short
  // after writing them is this import's, finishing.
  const keys = await ledgerKeys(dataFolder, { except: id });
  const earlier = earlierParts(keys);
  const chosen: ImportItem[] = [];
  for (const item of plan.items.filter((each) => options.ticked.has(each.id))) {
    if (item.becomes.kind === "kept_files") {
      const files = item.becomes.files.filter((file) => !covered(earlier, keys, file.ledgerKey));
      if (files.length === 0) outcome(item, "already_there", "an earlier import brought them in");
      else chosen.push({ ...item, becomes: { ...item.becomes, files }, ledgerKeys: files.map((file) => file.ledgerKey) });
    } else if (item.ledgerKeys.length > 0 && item.ledgerKeys.every((key) => keys.has(key))) outcome(item, "already_there", "an earlier import brought it in");
    else chosen.push(item);
  }

  // Everything that can refuse does so before anything is written: lines that don't fit. Only lines not already
  // there count, so an apply cut short after writing them can run again.
  const memory = new Map((await readMemory(dataFolder)).map((file) => [file.name, file]));
  for (const file of ["USER.md", "MEMORY.md"] as const) {
    const present = new Set((memory.get(file)?.text ?? "").split("\n").map(normalLine));
    const lines = chosen.flatMap((item) => (item.becomes.kind === "memory_line" && item.becomes.file === file && !present.has(normalLine(item.becomes.line)) ? [item.becomes.line] : []));
    const needed = lines.reduce((sum, line) => sum + line.length + 3, 0);
    const room = await roomLeft(dataFolder, file);
    if (needed > room) throw new Error(`The lines ticked for ${file} take about ${needed.toLocaleString("en")} characters, and it has room for ${room.toLocaleString("en")}: untick some, or tidy ${file} first.`);
  }

  // A backup of memory first, and what was installed before; an apply run again after a crash keeps the first ones.
  const backup = backupFolder(dataFolder, id);
  const marker = join(folder, "applying.json");
  type Marker = { readonly at: string; readonly existed: readonly MemoryFileName[]; readonly skillsBefore: readonly { readonly name: string; readonly fingerprint: string }[]; readonly ticked?: readonly string[] };
  let started = await readJsonFile<Marker>(marker);
  if (!started) {
    for (const file of memory.values()) if (file.text !== "") await writePrivate(join(backup, file.name), file.text);
    started = { at: now().toISOString(), existed: [...memory.values()].filter((file) => file.text !== "").map((file) => file.name), skillsBefore: (await installedSkills(options.folders)).map((skill) => ({ name: skill.name, fingerprint: skill.fingerprint })), ticked: [...options.ticked] };
    await writePrivate(marker, JSON.stringify(started));
  }
  else {
    // Run again after being cut short: memory as the person left it, without this import's own lines, is what undo
    // should put back (they may have tidied it in between: the second review).
    const ours = new Set(chosen.flatMap((item) => (item.becomes.kind === "memory_line" ? [normalLine(item.becomes.line)] : [])));
    for (const file of ["USER.md", "MEMORY.md"] as const) {
      const without = (memory.get(file)?.text ?? "").split("\n").filter((line) => !ours.has(normalLine(line))).join("\n");
      if (without.trim() !== "") await writeFile(join(backup, file), without, { mode: 0o600 });
    }
  }
  const existed = new Set(started.existed);
  const wrote = new Map<MemoryFileName, string>();
  const skillsBefore = new Set(started.skillsBefore.map((skill) => `${skill.name}:${skill.fingerprint}`));

  for (const file of ["USER.md", "MEMORY.md"] as const) {
    const items = chosen.filter((item) => item.becomes.kind === "memory_line" && item.becomes.file === file);
    if (items.length === 0) continue;
    const fromOf = new Map(items.map((item) => [item.becomes.kind === "memory_line" ? item.becomes.line : "", item.from]));
    const added = await addLines(dataFolder, file, items.map((item) => (item.becomes.kind === "memory_line" ? item.becomes.line : "")), (line) => ({ kind: "import", importId: id, source: sourceTitles[plan.source], from: fromOf.get(line) ?? "" }), now());
    if (!added.done) throw new Error(added.reason);
    wrote.set(file, added.hash);
    for (const item of items) {
      const line = item.becomes.kind === "memory_line" ? item.becomes.line : "";
      outcome(item, added.alreadyThere.includes(line) ? "already_there" : "brought_in");
    }
  }

  // The persona ticked takes SOUL.md's own part; Settings' name and way of talking stay (step 4's review, I7).
  for (const item of chosen) {
    if (item.becomes.kind !== "persona") continue;
    try {
      const written = await writePersonaOwn(dataFolder, item.becomes.text, { replaceOwn: true });
      if (written !== "has_own") wrote.set("SOUL.md", written.hash);
      outcome(item, "brought_in");
    } catch (error) {
      outcome(item, "not_brought_in", error instanceof Error ? error.message : String(error));
    }
  }

  const skills: { name: string; fingerprint: string }[] = [];
  const installed = new Map((await installedSkills(options.folders)).map((skill) => [skill.name, skill]));
  for (const item of chosen) {
    if (item.becomes.kind !== "skill") continue;
    // Checked as any skill is (invisible characters, size, files), from the import's copy of it.
    const checked = readSkillSource(join(folder, item.becomes.folder));
    if (typeof checked === "string") {
      outcome(item, "not_brought_in", checked);
      continue;
    }
    const existing = installed.get(checked.name);
    if (existing && existing.fingerprint === checked.fingerprint) {
      // Installed by this import before a crash (not there when it started): this import's, for undo.
      if (!skillsBefore.has(`${checked.name}:${checked.fingerprint}`)) skills.push({ name: checked.name, fingerprint: checked.fingerprint });
      outcome(item, skillsBefore.has(`${checked.name}:${checked.fingerprint}`) ? "already_there" : "brought_in");
      continue;
    }
    if (existing) {
      outcome(item, "not_brought_in", `hubnx Agent already has a different skill named ${checked.name}; remove it first to bring this one in`);
      continue;
    }
    await installSkill(options.folders, checked);
    skills.push({ name: checked.name, fingerprint: checked.fingerprint });
    outcome(item, "brought_in");
  }

  const schedules: { id: string; definition: string }[] = [];
  const store = scheduleStore(dataFolder);
  const used = new Set(readSchedulesNow(dataFolder).filter(({ state }) => state.status !== "deleted").map(({ state }) => state.definition.name.toLowerCase()));
  for (const item of chosen) {
    if (item.becomes.kind !== "schedule") continue;
    const scheduleId = scheduleIdFor(plan, item);
    const at = now().toISOString();
    const becomes = item.becomes;
    const defined = await store.change(scheduleId, (state) => {
      if (state) return { add: [], result: { added: false, definition: state.definition } };
      const definition: ScheduleDefinition = { id: scheduleId, name: freeName(becomes.name, used, sourceTitles[plan.source]), timing: becomes.timing, zone: becomes.zone, check: { kind: "always" }, action: becomes.action, monthlyLimitUsd: defaultMonthlyLimitUsd, setUpAt: at };
      // Paused by the person's own choice: it starts only when they resume it.
      return { add: [{ type: "defined", at, definition }, { type: "paused", at, by: "person" }], result: { added: true, definition } };
    });
    schedules.push({ id: scheduleId, definition: definitionFingerprint(defined.definition) });
    // Its words are the preview's; a schedule given another name, so two don't share one, says so.
    const renamed = defined.added && defined.definition.name !== becomes.name;
    outcome(item, defined.added ? "brought_in" : "already_there", renamed ? `named “${defined.definition.name}”: you have a schedule called ${becomes.name} already` : null);
  }

  const kept: KeptFile[] = [];
  for (const item of chosen) if (item.becomes.kind === "kept_files") kept.push(...item.becomes.files);
  if (kept.length > 0) {
    const passages = await indexKept(dataFolder, id, kept);
    for (const item of chosen) if (item.becomes.kind === "kept_files") outcome(item, "brought_in", `${passages.toLocaleString("en")} passages searchable in all`);
  }

  for (const item of chosen) {
    if (item.becomes.kind !== "model") continue;
    await options.setModel(item.becomes.route, item.becomes.model);
    outcome(item, "brought_in");
  }

  const keyItems = chosen.filter((item) => item.becomes.kind === "key");
  const values = keyItems.length > 0 ? await options.readKeys(keyItems.map((item) => (item.becomes.kind === "key" ? item.becomes.locator : ""))) : new Map<string, string | null>();
  for (const item of keyItems) {
    if (item.becomes.kind !== "key") continue;
    const value = values.get(item.becomes.locator) ?? null;
    if (value === null) {
      outcome(item, "not_brought_in", "it's no longer where it was found");
      continue;
    }
    const result = await options.keepKey(item.becomes.key, item.becomes.label, value);
    outcome(item, result === "kept" ? "brought_in" : result === "already_kept" ? "already_there" : "not_brought_in", result === "declined" ? "you said no" : null);
  }

  const applied: Applied = {
    at: now().toISOString(),
    ticked: [...options.ticked],
    // Only the files this import wrote, each as its write left it: a line the person added meanwhile makes Undo say the
    // file changed, never take it away (I4).
    memory: [...wrote].map(([file, hash]) => ({ file, existed: existed.has(file), after: hash })),
    schedules,
    skills,
    outcomes,
  };
  // Only what's in hubnx Agent now goes in the ledger: a skill turned away (a name already used) is offered again.
  const inSurehand = new Set(outcomes.filter((each) => each.outcome !== "not_brought_in").map((each) => each.id));
  await appendLedger(dataFolder, { import: id, at: applied.at, keys: chosen.filter((item) => inSurehand.has(item.id)).flatMap((item) => item.ledgerKeys) });
  await writeFile(join(folder, "report.md"), renderReport(plan, outcomes), { mode: 0o600 });
  await writePrivate(join(folder, "applied.json"), JSON.stringify(applied, null, 1));
  await rm(marker, { force: true });
  return outcomes;
}

/** A schedule's definition as it was set up, so undo can tell one the person changed since. */
function definitionFingerprint(definition: ScheduleDefinition): string {
  return createHash("sha256").update(JSON.stringify([definition.name, definition.timing, definition.zone, definition.check, definition.action, definition.monthlyLimitUsd])).digest("hex").slice(0, 16);
}

async function appendLedger(dataFolder: string, entry: Record<string, unknown>): Promise<void> {
  const path = join(importsFolder(dataFolder), "ledger.jsonl");
  await writeFile(path, `${JSON.stringify(entry)}\n`, { flag: "a", mode: 0o600 });
}

function renderReport(plan: ImportPlan, outcomes: readonly ItemOutcome[]): string {
  const title = sourceTitles[plan.source];
  const view = outcomesView(plan, outcomes);
  const lines = [`# What came over from ${title}`, "", `${view.summary}.`, ""];
  for (const section of view.sections) {
    lines.push(`## ${section.title}`, "");
    if (section.file) lines.push(`In ${section.file}.`, "");
    for (const item of section.items) lines.push(maskSecrets(`- ${item.words}${item.note ? ` — ${item.note}` : ""}`));
    lines.push("");
  }
  const unticked = plan.items.length - outcomes.length;
  if (unticked > 0) lines.push(`${unticked.toLocaleString("en")} things were left unticked in the preview, so they weren't brought in.`, "");
  if (plan.leftBehind.length > 0) {
    lines.push("## Left behind", "");
    for (const left of plan.leftBehind) lines.push(`- ${left.what}: ${left.why}`);
    lines.push("");
  }
  lines.push(`Every file read is accounted for in the preview's last section; the ones copied are in this import's archive, unchanged.`);
  return `${lines.join("\n")}\n`;
}

/**
 * Undoes an import: memory files put back where they're unchanged since (a file changed since is left, with its
 * backup named), skills it installed removed if unchanged, its schedules deleted, its kept files no longer searched.
 * Keys and the model setting stay, said so: a key may be in use.
 */
export async function undoImport(dataFolder: string, folders: Folders, id: string, now: () => Date = () => new Date()): Promise<readonly string[]> {
  const folder = importFolder(dataFolder, id);
  const applied = await readJsonFile<Applied>(join(folder, "applied.json"));
  if (!applied) throw new Error(`The import ${id} hasn't been applied, so there's nothing to undo`);
  if (await readJsonFile(join(folder, "undone.json"))) throw new Error("That import was undone already.");
  const said: string[] = [];
  for (const entry of applied.memory) {
    // Under the memory lock, and only if unchanged since the import: an edit made since is never overwritten.
    const before = entry.existed ? await readFile(join(backupFolder(dataFolder, id), entry.file), "utf8").catch(() => null) : null;
    const restored = await restoreMemoryFile(dataFolder, entry.file, before, entry.after, { kind: "import_undone", importId: id, source: sourceOf(id) }, now());
    if (!restored) said.push(`${titleOf(entry.file)} was changed since the import, so it's left as it is (its copy from before is kept in hubnx Agent's backups).`);
  }
  const installed = new Map((await installedSkills(folders)).map((skill) => [skill.name, skill]));
  for (const skill of applied.skills) {
    if (installed.get(skill.name)?.fingerprint === skill.fingerprint) await removeSkill(folders, skill.name);
    else said.push(`The skill ${skill.name} was changed or removed since, so it's left as it is.`);
  }
  // A schedule is removed only as it came: still paused by the person and unchanged. One they resumed or changed
  // since is theirs now, and kept (the 9a review).
  const store = scheduleStore(dataFolder);
  for (const schedule of applied.schedules) {
    const kept = await store.change(schedule.id, (state) => {
      if (!state || state.status === "deleted") return { add: [], result: null };
      const asImported = state.status === "paused" && state.pausedBy === "person" && definitionFingerprint(state.definition) === schedule.definition;
      return asImported ? { add: [{ type: "deleted", at: now().toISOString() }], result: null } : { add: [], result: state.definition.name };
    });
    if (kept) said.push(`The schedule ${kept} was resumed or changed since the import, so it's kept.`);
  }
  await removeIndex(dataFolder, id);
  await appendLedger(dataFolder, { import: id, at: now().toISOString(), undone: true });
  // Written only if not there yet: a second Undo at the same moment is refused, never written twice (I9).
  await writeFile(join(folder, "undone.json"), JSON.stringify({ at: now().toISOString() }), { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("That import was undone already.");
    throw error;
  });
  if (applied.outcomes.some((each) => each.outcome === "brought_in" && (each.kind === "model" || each.kind === "key"))) said.push("The AI it used and the keys brought in are kept (a key may be in use): change them in hubnx Agent's settings.");
  return said;
}

/** An import's source, in words, from its id ("20261117-100000-openclaw"). */
function sourceOf(id: string): string {
  const source = id.split("-").slice(2).join("-") as keyof typeof sourceTitles;
  return sourceTitles[source] ?? source;
}

/** A memory file as the person knows it. */
function titleOf(file: MemoryFileName): string {
  return file === "USER.md" ? "About you (USER.md)" : file === "MEMORY.md" ? "Worth remembering (MEMORY.md)" : "Who it is (SOUL.md)";
}

/**
 * "Kept to search" › Remove (decision 6): every note and conversation an import kept, and its search index, gone for
 * good; the memory lines it brought stay (they're on the Memory screen). Said once, so the row doesn't come back.
 */
export async function removeKept(dataFolder: string, id: string, now: () => Date = () => new Date()): Promise<void> {
  const folder = importFolder(dataFolder, id);
  if (!(await readJsonFile<Applied>(join(folder, "applied.json")))) throw new Error("That import wasn't brought in, so it keeps nothing to search.");
  await removeIndex(dataFolder, id);
  await rm(join(folder, "kept"), { recursive: true, force: true });
  await writePrivate(join(folder, "kept-removed.json"), JSON.stringify({ at: now().toISOString() }));
}

/** What each applied import keeps to search, for the Memory screen: one row each, never every conversation. */
export async function keptToSearch(dataFolder: string): Promise<readonly { readonly id: string; readonly source: ImportPlan["source"]; readonly madeAt: string; readonly what: readonly string[] }[]> {
  const names = (await readdir(importsFolder(dataFolder)).catch(() => [] as string[])).filter((name) => /^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(name)).sort().reverse();
  const rows: { id: string; source: ImportPlan["source"]; madeAt: string; what: string[] }[] = [];
  for (const name of names) {
    const folder = importFolder(dataFolder, name);
    const applied = await readJsonFile<Applied>(join(folder, "applied.json"));
    if (!applied || (await readJsonFile(join(folder, "undone.json"))) || (await readJsonFile(join(folder, "kept-removed.json")))) continue;
    const plan = await readPlan(dataFolder, name).catch(() => null);
    if (!plan) continue;
    const what = plan.items.flatMap((item) => (item.becomes.kind === "kept_files" && applied.ticked.includes(item.id) ? [item.becomes.label] : []));
    if (what.length > 0) rows.push({ id: name, source: plan.source, madeAt: plan.madeAt, what });
  }
  return rows;
}
