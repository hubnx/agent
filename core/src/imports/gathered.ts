// What an import's reader gathers as it reads a source: the files read (each listed with what became of it), the
// items, what's left behind and why, and what an earlier import already brought in. Every source's reader uses it,
// so they read, list, number and keep things the same way.
//
// Every read and every folder listed stays inside the real folder of its root: a path is checked after links are
// resolved on the way to it, and the last part is opened without following a link (the 9a review: a linked folder
// and an include through one escaped). The import is made in a hidden staging folder, moved into place by `savePlan`.

import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative as relativeTo } from "node:path";
import { readMemory, type MemoryFileName } from "../memory/files.ts";
import { maskSecrets } from "../safety/secrets.ts";
import { readSkillSource } from "../tools/skills.ts";
import { messageParts, renderConversation, type Conversation } from "./conversations.ts";
import { earlierParts, importFolder, importsFolder, newPartsFrom, normalLine, partKey, riskOf, stagingFolder, type EarlierParts, type ImportItem, type KeptFile, type LeftBehind, type SourceFile } from "./plan.ts";
import { copySourceFile, fingerprintOf, listFolder, readSourceFile, writePrivate, type FolderEntry, type SourceRead } from "./source-files.ts";

export type PlanOptions = {
  readonly dataFolder: string;
  readonly roots: Readonly<Record<string, string>>;
  readonly timeZone: string;
  readonly now: Date;
  /** The folder or file the person named, if they named one: then nothing outside it is read. */
  readonly given?: string;
};

/** A staging or reading folder left by a run that stopped: removed when the next one starts. */
const staleMs = 60 * 60_000;

const throughLink = "it's reached through a link to somewhere else, which an import never follows";

/** What a reader gathers as it goes, then hands to the plan. */
export class Gathered {
  readonly files: SourceFile[] = [];
  readonly items: ImportItem[] = [];
  readonly leftBehind: LeftBehind[] = [];
  alreadyImported = 0;
  readonly dataFolder: string;
  readonly id: string;
  readonly roots: Readonly<Record<string, string>>;
  readonly earlier: ReadonlySet<string>;
  /** Where the import is made, until `savePlan` moves it into place. */
  readonly folder: string;
  /** Where databases are copied to be read, inside the data folder, removed after each read. */
  readonly scratch: string;
  private readonly parts: EarlierParts;
  private readonly counters = new Map<string, number>();
  private readonly usedPaths = new Set<string>();
  private readonly realRoots = new Map<string, string | null>();
  private present: Map<MemoryFileName, Set<string>> | null = null;
  private readonly kept = new Map<string, KeptFile[]>();

  private constructor(dataFolder: string, id: string, roots: Readonly<Record<string, string>>, earlier: ReadonlySet<string>) {
    this.dataFolder = dataFolder;
    this.id = id;
    this.roots = roots;
    this.earlier = earlier;
    this.parts = earlierParts(earlier);
    this.folder = stagingFolder(dataFolder, id);
    this.scratch = join(importsFolder(dataFolder), ".reading");
  }

  static async create(dataFolder: string, id: string, roots: Readonly<Record<string, string>>, earlier: ReadonlySet<string>): Promise<Gathered> {
    const gathered = new Gathered(dataFolder, id, roots, earlier);
    await removeStale(importsFolder(dataFolder), (name) => name.endsWith(".making"));
    await removeStale(gathered.scratch, () => true);
    // Two previews made in the same second would share a name: the earlier, applied or not, is never overwritten.
    if (await stat(importFolder(dataFolder, id)).then(() => true, () => false)) throw new Error("An import was made a moment ago under the same name; wait a second and run it again.");
    // An unfinished one of this name (a run that stopped) is cleared first.
    await rm(gathered.folder, { recursive: true, force: true });
    await mkdir(gathered.folder, { recursive: true, mode: 0o700 });
    return gathered;
  }

  /** The root's real folder (links resolved), or null when it isn't there. */
  private async realRoot(root: string): Promise<string | null> {
    if (!this.realRoots.has(root)) this.realRoots.set(root, await realpath(this.roots[root]!).catch(() => null));
    return this.realRoots.get(root)!;
  }

  /** Whether a path's folder, links resolved, is inside the root's real folder. */
  async inside(root: string, path: string): Promise<boolean> {
    const real = await this.realRoot(root);
    if (!real) return false;
    const folder = await realpath(dirname(path)).catch(() => null);
    if (!folder) return true; // Not there: the read itself says so.
    const within = relativeTo(real, folder);
    return within === "" || (!within.startsWith("..") && !isAbsolute(within));
  }

  /** Reads a file of the source, copying it into the archive, and lists it. */
  async read(root: string, relative: string, options: { readonly holdsKeys?: boolean; readonly largestBytes?: number } = {}): Promise<SourceRead> {
    const path = join(this.roots[root]!, relative);
    if (!(await this.inside(root, path))) {
      const refused = { kind: "skipped", reason: throughLink } as const;
      this.list(root, relative, refused, "unreadable");
      return refused;
    }
    const read = await readSourceFile(path, { ...(options.largestBytes ? { largestBytes: options.largestBytes } : {}), ...(options.holdsKeys ? {} : { copyTo: this.archivePath(root, relative) }) });
    this.list(root, relative, read, options.holdsKeys ? "not_copied" : "archived");
    return read;
  }

  /** Reads a file by its full path, under the root that holds it; a file under none is never read. */
  async readPath(path: string, options: { readonly holdsKeys?: boolean; readonly largestBytes?: number } = {}): Promise<SourceRead> {
    for (const [root, folder] of Object.entries(this.roots)) {
      const within = relativeTo(folder, path);
      if (within !== "" && !within.startsWith("..") && !isAbsolute(within)) return this.read(root, within, options);
    }
    const refused = { kind: "skipped", reason: "it's outside the folders this import reads" } as const;
    this.list("elsewhere", path, refused, "unreadable");
    return refused;
  }

  /** Copies a file of any size into the archive, a megabyte at a time, and lists it; its copy's path, or null. */
  async copy(root: string, relative: string, largestBytes: number): Promise<string | null> {
    const path = join(this.roots[root]!, relative);
    if (!(await this.inside(root, path))) {
      this.list(root, relative, { kind: "skipped", reason: throughLink }, "unreadable");
      return null;
    }
    const copied = await copySourceFile(path, this.archivePath(root, relative), largestBytes);
    if (copied.kind === "skipped") {
      this.list(root, relative, copied, "unreadable");
      return null;
    }
    this.list(root, relative, { kind: "read", bytes: copied.bytes, fingerprint: copied.fingerprint }, "archived");
    return this.archivePath(root, relative);
  }

  /** A folder of the source, listed without following links; refused (and said) when it's reached through one. */
  async listUnder(root: string, relative: string, options: { readonly deepest: number; readonly most: number }): Promise<{ readonly entries: readonly FolderEntry[]; readonly cut: boolean } | null> {
    const folder = join(this.roots[root]!, relative);
    const real = await this.realRoot(root);
    const resolved = await realpath(folder).catch(() => null);
    if (!real || !resolved) return { entries: [], cut: false };
    const within = relativeTo(real, resolved);
    if (within.startsWith("..") || isAbsolute(within)) {
      this.leave(relative || root, `${throughLink}: copy what's there into the folder itself if you want it`);
      return null;
    }
    return listFolder(folder, options);
  }

  /** Lists a file read, with what became of it. */
  list(root: string, relative: string, read: SourceRead | { readonly kind: "read"; readonly bytes: number; readonly fingerprint: string }, kept: SourceFile["kept"]): void {
    if (read.kind === "skipped") {
      if (read.reason !== "it isn't there") this.files.push({ root, relative, bytes: 0, fingerprint: "", kept: "unreadable", note: read.reason });
      return;
    }
    this.files.push({ root, relative, bytes: read.bytes, fingerprint: read.fingerprint, kept, note: read.kind === "not_text" ? "not UTF-8 text, so it's kept as it is and not read" : null });
  }

  archivePath(root: string, relative: string): string {
    return join(this.folder, "archive", root, relative);
  }

  nextId(prefix: string): string {
    const next = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, next);
    return `${prefix}${next}`;
  }

  /** Adds an item unless an earlier import brought it in. */
  add(prefix: string, item: Omit<ImportItem, "id">): void {
    if (item.ledgerKeys.length > 0 && item.ledgerKeys.every((key) => this.earlier.has(key))) {
      this.alreadyImported++;
      return;
    }
    this.items.push({ id: this.nextId(prefix), ...item });
  }

  /** Something not brought in, and why; masked, since a left-behind setting can hold a key. */
  leave(what: string, why: string): void {
    this.leftBehind.push({ what: maskSecrets(what), why: maskSecrets(why) });
  }

  /**
   * A line for hubnx Agent's memory: left out if hubnx Agent's memory already says it; judged risky on its own words, then
   * kept with any key in it masked, so a key never reaches memory through an import (only through a key's own yes).
   */
  async addMemoryLine(file: "USER.md" | "MEMORY.md", line: string, from: string, options: { readonly unticked?: string } = {}): Promise<void> {
    this.present ??= new Map((await readMemory(this.dataFolder)).map((each) => [each.name, new Set(each.text.split("\n").map(normalLine))]));
    const normal = normalLine(line);
    if (this.present.get(file)?.has(normal)) {
      this.alreadyImported++;
      return;
    }
    // A risk says why first; else the source's own reason to wait for a tick, if it has one.
    const why = riskOf(line) ?? options.unticked ?? null;
    this.add(file === "USER.md" ? "u" : "m", { from, becomes: { kind: "memory_line", file, line: maskSecrets(line) }, starts: why ? "unticked" : "ticked", why, ledgerKeys: [`line:${file}:${fingerprintOf(normal)}`] });
  }

  /**
   * The skills under each of these folders: a folder with a SKILL.md, found at any depth as OpenClaw finds them (not
   * below another skill), copied whole into the archive, then checked as any skill is; offered unticked.
   */
  async readSkills(root: string, folders: readonly string[], entries: readonly FolderEntry[]): Promise<void> {
    const skills = entries
      .filter((entry) => entry.kind === "file" && basename(entry.relative) === "SKILL.md" && folders.some((folder) => entry.relative.startsWith(`${folder}/`)))
      .map((entry) => dirname(entry.relative))
      .sort();
    const outermost = skills.filter((skill) => !skills.some((other) => other !== skill && skill.startsWith(`${other}/`)));
    // What's in a skills folder but isn't a skill: named, so nothing there goes unmentioned.
    for (const folder of folders) {
      for (const entry of entries.filter((each) => each.relative.startsWith(`${folder}/`) && each.relative.split("/").length === folder.split("/").length + 1)) {
        if (outermost.some((skill) => skill === entry.relative || skill.startsWith(`${entry.relative}/`))) continue;
        if (entry.kind === "folder") this.leave(entry.relative, "it has no SKILL.md, so it isn't a skill");
        else if (entry.kind === "file") this.leave(entry.relative, "a file loose in the skills folder, not a skill");
      }
    }
    for (const relative of outermost) {
      const files = entries.filter((entry) => entry.relative.startsWith(`${relative}/`));
      if (files.some((entry) => entry.kind === "link" || entry.kind === "other")) {
        this.leave(relative, "the skill holds a link or a special file, which an import never copies");
        continue;
      }
      // A skill comes whole or not at all: one file refused (a hard link, too large, unreadable) leaves it (the 9c review).
      let refused: string | null = null;
      for (const file of files.filter((entry) => entry.kind === "file")) {
        const read = await this.read(root, file.relative, { largestBytes: 20_000_000 });
        if (read.kind === "skipped") refused ??= `${file.relative.slice(relative.length + 1)} couldn't be read (${read.reason})`;
      }
      if (refused) {
        this.leave(relative, `${refused}, so the skill isn't offered: it would come without it`);
        continue;
      }
      const checked = readSkillSource(this.archivePath(root, relative));
      if (typeof checked === "string") {
        this.leave(relative, `not a skill hubnx Agent can use: ${checked}`);
        continue;
      }
      this.add("k", {
        from: relative,
        becomes: { kind: "skill", folder: join("archive", root, relative), name: checked.name, description: checked.description },
        starts: "unticked",
        // ClawHub (OpenClaw's store) writes where a skill came from beside it (`.clawdhub` before July 2026).
        why: files.some((entry) => entry.relative === `${relative}/.clawhub/origin.json` || entry.relative === `${relative}/.clawdhub/origin.json`) ? "it was installed from ClawHub: someone else's skill" : null,
        ledgerKeys: [`skill:${checked.fingerprint}`],
      });
    }
  }

  /** A file path in the import's folder no other kept file has: "c1.md", then "c1-2.md". */
  private uniquePath(path: string): string {
    let candidate = path;
    for (let number = 2; this.usedPaths.has(candidate.toLowerCase()); number++) candidate = path.replace(/(\.[a-z]+)?$/, `-${number}$1`);
    this.usedPaths.add(candidate.toLowerCase());
    return candidate;
  }

  /**
   * Keeps a conversation as a file now (none is held in memory), or only its new messages when an earlier import
   * brought its first ones. `group` collects files for one tick: "conversations".
   */
  async keepConversation(folder: string, conversation: Conversation): Promise<void> {
    const parts = messageParts(conversation);
    const identity = `${folder}/${conversation.id}`;
    const from = newPartsFrom(this.parts, "conversation", identity, parts);
    if (from === null || parts.length === 0) {
      if (from === null) this.alreadyImported++;
      return;
    }
    const path = this.uniquePath(`kept/conversations/${folder.split("/").map(safeName).join("/")}/${safeName(conversation.id)}.md`);
    await writePrivate(join(this.folder, path), renderConversation(conversation, from));
    this.keptIn("conversations").push({ path, from: maskSecrets(conversation.title ?? conversation.id), passages: parts.length - from, ledgerKey: partKey("conversation", identity, parts) });
  }

  /** Keeps a note file now, or only its lines after those an earlier import brought. */
  async keepNote(group: string, identity: string, path: string, text: string): Promise<void> {
    // Without the file's last line break: a line added after the last one would otherwise change the last part.
    const parts = text.replace(/\n+$/, "").split("\n");
    const from = newPartsFrom(this.parts, "note", identity, parts);
    if (from === null) {
      this.alreadyImported++;
      return;
    }
    const kept = this.uniquePath(path);
    const shown = from > 0 ? `(Continued: its first ${from.toLocaleString("en")} lines came over in an earlier import.)\n\n${parts.slice(from).join("\n")}` : text;
    await writePrivate(join(this.folder, kept), maskSecrets(shown));
    this.keptIn(group).push({ path: kept, from: identity, passages: shown.split(/\n\s*\n/).length, ledgerKey: partKey("note", identity, parts) });
  }

  private keptIn(group: string): KeptFile[] {
    if (!this.kept.has(group)) this.kept.set(group, []);
    return this.kept.get(group)!;
  }

  /** Makes the one tick for a group of kept files, if any were kept: "3 conversations with ChatGPT, 10 messages". */
  finishKept(group: string, from: string, label: (files: readonly KeptFile[]) => string): void {
    const files = this.kept.get(group) ?? [];
    this.kept.delete(group);
    if (files.length === 0) return;
    this.add("n", { from, becomes: { kind: "kept_files", label: label(files), files }, starts: "ticked", why: null, ledgerKeys: files.map((file) => file.ledgerKey) });
  }
}

/** Removes what a run that stopped left more than an hour ago (staging folders, database copies), and only that. */
async function removeStale(folder: string, isLeftover: (name: string) => boolean): Promise<void> {
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const name of names.filter(isLeftover)) {
    const path = join(folder, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > staleMs) await rm(path, { recursive: true, force: true });
  }
}

/** "1 conversation", "4 messages"; `plural` when it isn't the noun with an s. */
export function counted(count: number, noun: string, plural = `${noun}s`): string {
  return `${count.toLocaleString("en")} ${count === 1 ? noun : plural}`;
}

/** A name safe as one part of a file path. */
export function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100) || "unnamed";
}
