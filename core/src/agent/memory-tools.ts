// The two tools that give the model its memory: `memory` changes one line at a time, `search_memory` finds
// what was noted before. Both stay in the person's own folder. A save runs without asking in a clean
// conversation and asks after outside content was read, so a web page can't plant a standing instruction
// (gate.ts, "remembers"); every save is shown to the person in the reply and the log (docs/port/memory.md).

import { appendNote, changeLine, searchMemory, type LineChangeResult } from "../memory/files.ts";
import type { SafeTool } from "./guard.ts";

type MemoryChange =
  | { readonly action: "remember"; readonly file: "MEMORY.md" | "USER.md"; readonly line: string }
  | { readonly action: "replace"; readonly file: "MEMORY.md" | "USER.md"; readonly old: string; readonly new: string }
  | { readonly action: "forget"; readonly file: "MEMORY.md" | "USER.md"; readonly line: string }
  | { readonly action: "note"; readonly text: string };

export const memoryToolName = "memory";
const searchMemoryToolName = "search_memory";
/** Every memory tool's name: a private chat has them from its first turn (session.ts adds them). */
export const memoryToolNames: readonly string[] = [memoryToolName, searchMemoryToolName];

export function memoryTools(options: { readonly dataFolder: string; readonly timeZone: string; readonly now?: () => Date }): SafeTool[] {
  const now = options.now ?? (() => new Date());
  const memory: SafeTool = {
    spec: {
      name: memoryToolName,
      description: [
        "Change what you remember, one line at a time, in files the person can read and edit.",
        "remember: add a lasting fact to MEMORY.md, or a standing instruction about the person to USER.md (\"Always…\", \"Never…\", \"Prefers…\").",
        "replace: swap one exact current line for a new one. forget: remove one exact current line.",
        "note: add to today's notes what happened or was decided, for searching later.",
        "If a replace or forget fails, the person changed that line: use their version, shown with the failure.",
        "Before saving anything about health, religion or beliefs, money details, or private facts about other people, ask the person first.",
        "Never save passwords, keys or card numbers.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["remember", "replace", "forget", "note"] },
          file: { type: "string", enum: ["MEMORY.md", "USER.md"] },
          line: { type: "string" },
          old: { type: "string" },
          new: { type: "string" },
          text: { type: "string" },
        },
        required: ["action"],
      },
    },
    safety: {
      effect: "remembers",
      describe: (input) => {
        const change = parseChange(input);
        return typeof change === "string" ? { summary: "Change memory (the request is malformed)", undoable: true } : { ...cardOfChange(change), undoable: true };
      },
    },
    async run(input, _signal, call) {
      const change = parseChange(input);
      // A malformed request is refused by name; it never falls through to another action (a bad "action"
      // once read as "forget").
      if (typeof change === "string") return { output: change, outcome: "failed" };
      if (change.action === "note") {
        const day = await appendNote(options.dataFolder, change.text, now(), options.timeZone, { kind: "surehand", callId: call?.id ?? "unknown" });
        return { output: `Noted in notes/${day}.md: ${change.text}`, outcome: "succeeded" };
      }
      const result = await changeLine(options.dataFolder, change.file, lineChange(change), { kind: "surehand", callId: call?.id ?? "unknown" });
      if (!result.done) return { output: failureText(change.file, result), outcome: "failed" };
      return { output: `${describeChange(change)}: done.`, outcome: "succeeded" };
    },
  };

  const search: SafeTool = {
    spec: {
      name: searchMemoryToolName,
      description: "Search your notes and memory files for something said or decided before, by keywords. Use it when an answer depends on earlier days.",
      inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Search memory for “${queryOf(input)}”`, undoable: true }), onlyLooks: () => true },
    async run(input) {
      const hits = await searchMemory(options.dataFolder, queryOf(input));
      if (hits.length === 0) return { output: "Nothing in memory matches.", outcome: "succeeded" };
      return { output: hits.map((hit) => `${hit.file}: ${hit.line}`).join("\n"), outcome: "succeeded" };
    },
  };

  return [memory, search];
}

/** The model's input as a change, or what's wrong with it, in words the model can act on. */
function parseChange(input: unknown): MemoryChange | string {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const text = (name: string): string | null => (typeof given[name] === "string" && (given[name] as string).trim() !== "" ? (given[name] as string) : null);
  const action = given["action"];
  if (action === "note") {
    const note = text("text");
    return note === null ? "A note needs its text." : { action, text: note };
  }
  if (action !== "remember" && action !== "replace" && action !== "forget") return `Unknown action ${JSON.stringify(action)}: use remember, replace, forget or note.`;
  const file = given["file"];
  if (file === "SOUL.md") return "SOUL.md is the person's to write; suggest the change to them instead.";
  if (file !== "MEMORY.md" && file !== "USER.md") return "Say which file: MEMORY.md for facts, USER.md for standing instructions.";
  if (action === "replace") {
    const old = text("old");
    const replacement = text("new");
    return old === null || replacement === null ? "A replace needs the exact current line (old) and its new text (new)." : { action, file, old, new: replacement };
  }
  const line = text("line");
  return line === null ? `A ${action} needs the line.` : { action, file, line };
}

function lineChange(change: Exclude<MemoryChange, { action: "note" }>) {
  switch (change.action) {
    case "remember":
      return { kind: "add", line: change.line } as const;
    case "replace":
      return { kind: "replace", old: change.old, new: change.new } as const;
    case "forget":
      return { kind: "remove", line: change.line } as const;
  }
}

function failureText(file: string, result: Extract<LineChangeResult, { done: false }>): string {
  if (result.current === null) return result.reason;
  // The file as it is now, so the model works from the person's version without another call.
  return `${result.reason}\n\n${file} now reads:\n${result.current.trim() === "" ? "(empty)" : result.current}`;
}

function queryOf(input: unknown): string {
  const query = (input as { query?: unknown } | null)?.query;
  return typeof query === "string" ? query : "";
}

/** A change as its card and receipt say it: "Save to MEMORY.md: Likes tea", then "Saved “Likes tea” to MEMORY.md". */
function cardOfChange(change: MemoryChange): { readonly summary: string; readonly object: string; readonly done: string; readonly notDone: string } {
  switch (change.action) {
    case "remember":
      return { summary: `Save to ${change.file}: ${change.line}`, object: `“${change.line}” to ${change.file}`, done: "Saved", notDone: "Not saved" };
    case "replace":
      return { summary: `Change in ${change.file}: “${change.old}” to “${change.new}”`, object: `“${change.old}” to “${change.new}” in ${change.file}`, done: "Changed", notDone: "Not changed" };
    case "forget":
      return { summary: `Remove from ${change.file}: ${change.line}`, object: `“${change.line}” from ${change.file}`, done: "Removed", notDone: "Not removed" };
    case "note":
      return { summary: `Note: ${change.text}`, object: `the note “${change.text}”`, done: "Noted", notDone: "Not noted" };
  }
}

function describeChange(change: MemoryChange): string {
  switch (change.action) {
    case "remember":
      return `Saved to ${change.file}: ${change.line}`;
    case "replace":
      return `Changed in ${change.file}: “${change.old}” to “${change.new}”`;
    case "forget":
      return `Removed from ${change.file}: ${change.line}`;
    case "note":
      return `Noted: ${change.text}`;
  }
}
