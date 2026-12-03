// Reading a person's Claude Code setup into an import plan (docs/port/imports.md › 11, 9c; the layout under
// What competitors show): their own instructions (`~/.claude/CLAUDE.md` and
// `~/.claude/rules/*.md`) as lines to tick, and their skills (`~/.claude/skills/<name>/SKILL.md`). The instructions
// were written for a coding agent, so every line starts unticked: the person keeps the ones that fit hubnx Agent.
// Sign-ins (`.credentials.json`) are never read; hooks, commands, agents, Claude's own notes and tool servers are
// named and left.

import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { counted, Gathered, type PlanOptions } from "./gathered.ts";
import { memoryLinesOf } from "./memory-lines.ts";
import { ledgerKeys, newImportId, stagingFolder, type ImportPlan } from "./plan.ts";
import { objectOf, parseJson } from "./source-files.ts";

/** `~/.claude`, or `CLAUDE_CONFIG_DIR`, or the folder the person named. */
export function findClaudeCode(env: NodeJS.ProcessEnv, home: string, given?: string): Readonly<Record<string, string>> | string {
  const folder = given ?? env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude");
  return existsSync(folder) ? { claude: folder } : `Claude Code's folder isn't at ${folder}. If it's somewhere else, name it: surehand import claude-code <folder>`;
}

/** Claude Code's own files and folders, each named with why it stays. */
const ownThings: readonly { readonly name: string; readonly what: string; readonly why: string }[] = [
  { name: ".credentials.json", what: "Claude Code's sign-in", why: "hubnx Agent never takes another app's sign-in (it wasn't read)" },
  { name: "commands", what: "Claude Code's commands", why: "they're prompts for a coding agent; hubnx Agent has no slash commands of its own yet" },
  { name: "agents", what: "Claude Code's agents", why: "they're coding helpers hubnx Agent doesn't run" },
  { name: "projects", what: "Claude Code's notes and transcripts per project", why: "written by Claude about coding work, not about you; they stay in Claude Code" },
  { name: "plugins", what: "Claude Code's plugins", why: "they run code inside Claude Code; hubnx Agent never brings them in" },
];

export async function planClaudeCode(options: PlanOptions): Promise<ImportPlan> {
  const id = newImportId("claude_code", options.now);
  const roots = { claude: options.roots["claude"]! };
  const gathered = await Gathered.create(options.dataFolder, id, roots, await ledgerKeys(options.dataFolder));
  try {
    await readClaudeCode(gathered);
  } catch (error) {
    await rm(stagingFolder(options.dataFolder, id), { recursive: true, force: true });
    throw error;
  }
  return { version: 1, id, source: "claude_code", roots, madeAt: options.now.toISOString(), files: gathered.files, items: gathered.items, leftBehind: gathered.leftBehind, alreadyImported: gathered.alreadyImported };
}

async function readClaudeCode(gathered: Gathered): Promise<void> {
  // The top, then rules/ and skills/ on their own and to their full depth: a well-used ~/.claude holds tens of
  // thousands of files elsewhere (file-history, projects), which would use up one listing first (the 9c review).
  const top = (await gathered.listUnder("claude", "", { deepest: 1, most: 5_000 }))?.entries ?? [];
  const under = async (folder: string, deepest: number) => {
    const listed = await gathered.listUnder("claude", folder, { deepest, most: 20_000 });
    if (listed?.cut) gathered.leave(`the rest of Claude Code's ${folder}/`, "it holds more than 20,000 files, so only the first were looked at");
    return (listed?.entries ?? []).map((entry) => ({ ...entry, relative: `${folder}/${entry.relative}` }));
  };
  const rules = await under("rules", 6);
  const skills = await under("skills", 8);
  const entries = [...top, ...rules, ...skills];
  const instructions = ["CLAUDE.md", ...rules.filter((entry) => entry.kind === "file" && entry.relative.endsWith(".md")).map((entry) => entry.relative).sort()];
  for (const file of instructions) {
    const read = await gathered.read("claude", file);
    if (read.kind !== "text") continue;
    const lines = memoryLinesOf(read.text, new Set());
    for (const candidate of lines.candidates) {
      // `@path` pulls in another file when Claude Code reads it: never followed by an import.
      if (/^@\S+$/.test(candidate.line)) {
        gathered.leave(`${file}, line ${candidate.at}`, "it pulls in another file, which an import never follows");
        continue;
      }
      // Written for a coding agent: every instruction waits for the person's tick.
      await gathered.addMemoryLine("USER.md", candidate.line, `${file}, line ${candidate.at}`, { unticked: "written for Claude Code: keep it if it fits hubnx Agent too" });
    }
    if (lines.inCode > 0) gathered.leave(`${counted(lines.inCode, "line")} inside code blocks in ${file}`, "code or examples, not instructions; they're in this import's archive");
    if (lines.inTable > 0) gathered.leave(`${counted(lines.inTable, "line")} in tables in ${file}`, "a table's rows aren't one instruction each; they're in this import's archive");
    for (const long of lines.tooLong) gathered.leave(`${file}, line ${long.at}`, `a passage of ${long.characters.toLocaleString("en")} characters, too long for one memory line (it's in this import's archive)`);
  }
  await gathered.readSkills("claude", ["skills"], entries);

  // Hooks run commands when things happen; Claude Code's settings can hold them.
  const settings = await gathered.read("claude", "settings.json", { holdsKeys: true });
  if (settings.kind === "text") {
    const parsed = parseJson(settings.text);
    if (!("failed" in parsed) && objectOf(objectOf(parsed.value)?.["hooks"])) gathered.leave("Claude Code's hooks", "they run commands when things happen; hubnx Agent never brings them in");
  }
  gathered.leave("Claude Code's tool servers (in ~/.claude.json)", "not read: hubnx Agent's tool servers can't reach the network yet, which most need");
  const present = new Set(entries.filter((entry) => !entry.relative.includes("/")).map((entry) => entry.relative));
  for (const thing of ownThings) if (present.has(thing.name)) gathered.leave(thing.what, thing.why);
  const known = new Set(["CLAUDE.md", "rules", "skills", "settings.json", ...ownThings.map((thing) => thing.name)]);
  const others = [...present].filter((name) => !known.has(name));
  if (others.length > 0) gathered.leave(`${counted(others.length, "other file or folder", "other files and folders")} in Claude Code's folder`, "Claude Code's own workings; they stay there");
}
