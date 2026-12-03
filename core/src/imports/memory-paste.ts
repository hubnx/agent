// An assistant's memory brought by asking it (docs/port/imports.md › 11, 9b): ChatGPT's export leaves out its saved
// memories, and Claude, Gemini, Grok and Muse have no export of them at all, so the person asks the assistant the
// question below and pastes its answer. The answer is the assistant's words about the person: each line to tick,
// risky ones unticked, as any import's.

import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Gathered, type PlanOptions } from "./gathered.ts";
import { memoryLinesOf } from "./memory-lines.ts";
import { ledgerKeys, newImportId, stagingFolder, type ImportPlan } from "./plan.ts";

/** What the person asks their old assistant; its two headings tell the lines for USER.md from those for MEMORY.md. */
export const memoryQuestion = [
  "I'm moving to another assistant. Write out everything you know about me: your saved memories, and what you've learned from our conversations. Use exactly these two headings:",
  "",
  "## About me and how I like answers",
  'One line each, starting with "- ": my preferences, instructions I\'ve given you, and how I like you to respond.',
  "",
  "## Facts worth keeping",
  'One line each, starting with "- ": facts about me, my life and work, the people in it, and my plans.',
  "",
  "Keep each line short, and add nothing else.",
].join("\n");

export function findPastedMemory(_env: NodeJS.ProcessEnv, _home: string, given?: string): Readonly<Record<string, string>> | string {
  return given ? { pasted: given } : 'Run "surehand import memory" to get the question to ask, then paste the answer';
}

/** Which memory file a heading's lines belong in; null when the heading doesn't say. */
function fileOfHeading(heading: string): "USER.md" | "MEMORY.md" | null {
  if (/about me|how i like|prefer|instruction|respond/i.test(heading)) return "USER.md";
  if (/fact|worth keeping|remember/i.test(heading)) return "MEMORY.md";
  return null;
}

export async function planPastedMemory(options: PlanOptions): Promise<ImportPlan> {
  const id = newImportId("memory", options.now);
  // The pasted file's folder is the root, so the file is read inside it like any source's.
  const pasted = options.roots["pasted"]!;
  const gathered = await Gathered.create(options.dataFolder, id, { pasted: dirname(pasted) }, await ledgerKeys(options.dataFolder));
  try {
    return await readPasted(gathered, pasted, options, id);
  } catch (error) {
    await rm(stagingFolder(options.dataFolder, id), { recursive: true, force: true });
    throw error;
  }
}

async function readPasted(gathered: Gathered, pasted: string, options: PlanOptions, id: string): Promise<ImportPlan> {
  const read = await gathered.readPath(pasted, {});
  if (read.kind !== "text") throw new Error(read.kind === "skipped" ? `The pasted answer couldn't be read: ${read.reason}` : "The pasted answer isn't plain text");

  // Split at headings; lines before any heading are facts.
  let file: "USER.md" | "MEMORY.md" = "MEMORY.md";
  const sections: { file: "USER.md" | "MEMORY.md"; lines: string[]; startsAt: number }[] = [{ file, lines: [], startsAt: 1 }];
  read.text.split(/\r?\n/).forEach((line, index) => {
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line)?.[1] ?? /^\s*\*\*(.+)\*\*:?\s*$/.exec(line)?.[1] ?? null;
    if (heading !== null) {
      file = fileOfHeading(heading) ?? file;
      sections.push({ file, lines: [], startsAt: index + 2 });
    } else sections.at(-1)!.lines.push(line);
  });
  for (const section of sections) {
    const lines = memoryLinesOf(section.lines.join("\n"), new Set(), { onePerLine: true });
    for (const candidate of lines.candidates) await gathered.addMemoryLine(section.file, candidate.line, `the pasted answer, line ${section.startsAt + candidate.at - 1}`);
    for (const long of lines.tooLong) gathered.leave(`the pasted answer, line ${section.startsAt + long.at - 1}`, `a passage of ${long.characters.toLocaleString("en")} characters, too long for one memory line`);
  }
  if (gathered.items.length === 0 && gathered.alreadyImported === 0) throw new Error("The pasted answer has no lines to bring in. Ask the question again, and paste all of the answer.");
  return { version: 1, id, source: "memory", roots: { pasted }, madeAt: options.now.toISOString(), files: gathered.files, items: gathered.items, leftBehind: gathered.leftBehind, alreadyImported: gathered.alreadyImported };
}
