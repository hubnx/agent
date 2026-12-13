// The preview: an import's plan as a checklist the person edits (docs/port/imports.md › 3), and their ticks read
// back. Only each line's box and its id are read, so a line can't be edited into something else here.

import { placeShown } from "../running/place-shown.ts";
import { maskSecrets } from "../safety/secrets.ts";
import { routeName } from "../models/routes.ts";
import { describeWhen } from "../schedules/timing.ts";
import type { ItemOutcome } from "./apply.ts";
import type { ImportItem, ImportPlan, KeyFound } from "./plan.ts";
import { sourceTitles } from "./plan.ts";

// Each kind of thing an import brings, as the preview groups it and as what came of it is grouped after (`done`: that
// heading, with the file said apart, in small text: v1-step4.md › Review of 4a and 4b).
const sections: readonly { readonly title: string; readonly done: string; readonly file: "USER.md" | "MEMORY.md" | null; readonly note: string; readonly holds: (item: ImportItem) => boolean }[] = [
  { title: "About you (USER.md)", done: "About you", file: "USER.md", note: "Lines hubnx Agent follows about you. Imported ones were mostly written by the other agent, not you: keep the ones that are right.", holds: (item) => item.becomes.kind === "memory_line" && item.becomes.file === "USER.md" },
  { title: "Worth remembering (MEMORY.md)", done: "Worth remembering", file: "MEMORY.md", note: "Facts hubnx Agent keeps in mind.", holds: (item) => item.becomes.kind === "memory_line" && item.becomes.file === "MEMORY.md" },
  { title: "Persona", done: "Persona", file: null, note: "Who hubnx Agent is. Ticked, it replaces hubnx Agent's own (a backup is kept), so it starts unticked.", holds: (item) => item.becomes.kind === "persona" },
  { title: "Notes and conversations", done: "Notes and conversations", file: null, note: "Kept apart from hubnx Agent's memory, and searched as someone else's words: anything found there is checked with you before hubnx Agent acts on it.", holds: (item) => item.becomes.kind === "kept_files" },
  { title: "Skills", done: "Skills", file: null, note: "A skill runs code, in hubnx Agent's sandbox and without the network. They start unticked: tick the ones you use.", holds: (item) => item.becomes.kind === "skill" },
  { title: "Schedules", done: "Schedules (paused until you resume them)", file: null, note: "They arrive paused: resume each when you want it (\"resume Morning briefing\").", holds: (item) => item.becomes.kind === "schedule" },
  { title: "Model", done: "Model", file: null, note: "Which model hubnx Agent uses. Ticked, it replaces the one set now, so it starts unticked.", holds: (item) => item.becomes.kind === "model" },
  { title: "Keys", done: "Keys", file: null, note: "Each is asked about once more when the import is applied, and kept in this computer's key store. Never shown here.", holds: (item) => item.becomes.kind === "key" },
];

/**
 * What to know before keeping a key found, said where it's asked about. A Telegram or Discord bot is read by one program
 * at a time: one the other app still runs with would fight hubnx Agent for its messages (v1-step4.md › Review of 4a and 4b).
 */
export function keyNote(plan: ImportPlan, key: KeyFound): string | null {
  const title = sourceTitles[plan.source];
  return key.kind !== "model_key" ? `${title} may still be using this bot. Stop ${title} first, or keep this bot for ${title} and make a new one for hubnx Agent.` : null;
}

/** One line of shown text: no line breaks, and no key, whatever the source put in it. */
function shown(text: string): string {
  return maskSecrets(text).replace(/\s+/g, " ").trim();
}

function describe(item: ImportItem): string {
  const becomes = item.becomes;
  switch (becomes.kind) {
    case "memory_line":
      return shown(becomes.line);
    case "persona": {
      // Its words, without the file's headings.
      const start = Array.from(shown(becomes.text.split("\n").filter((line) => !/^#{1,6}\s/.test(line.trim())).join(" ")));
      return `The persona from ${item.from}: “${start.slice(0, 160).join("")}${start.length > 160 ? "…" : ""}” (${becomes.text.length.toLocaleString("en")} characters; all of it is in this import's archive)`;
    }
    case "kept_files":
      return becomes.label;
    case "skill":
      return `${becomes.name}: ${shown(becomes.description)}`;
    case "schedule":
      // The sentence starts with the schedule's name.
      return shown(becomes.sentence);
    case "model":
      return `${becomes.model}, through ${routeName(becomes.route)}`;
    case "key":
      return becomes.label;
  }
}

export type PreviewContext = {
  /** Characters left in each memory file now, so the person sees what fits. */
  readonly room: { readonly "USER.md": number; readonly "MEMORY.md": number };
  /** The command that applies it, as the person types it. */
  readonly applyCommand: string;
  /** The person's zone and the time now, for when the preview was made. */
  readonly timeZone: string;
  readonly now: Date;
};

/**
 * What came of an import, grouped as its preview was ("About you", "Schedules (paused until you resume them)"), each
 * line in the preview's words; one place for the command's report and the app's screen.
 */
export type OutcomesView = {
  /** "Brought in 9 · not brought in 2". */
  readonly summary: string;
  readonly sections: readonly {
    readonly title: string;
    /** The memory file its lines are in, said once in small text rather than before every line. */
    readonly file: string | null;
    readonly items: readonly { readonly words: string; readonly outcome: ItemOutcome["outcome"]; readonly note: string | null }[];
  }[];
};

export function outcomesView(plan: ImportPlan, outcomes: readonly ItemOutcome[]): OutcomesView {
  const counted = (outcome: ItemOutcome["outcome"]) => outcomes.filter((each) => each.outcome === outcome).length;
  const summary = [`Brought in ${counted("brought_in").toLocaleString("en")}`, counted("already_there") > 0 ? `already in hubnx Agent ${counted("already_there").toLocaleString("en")}` : "", counted("not_brought_in") > 0 ? `not brought in ${counted("not_brought_in").toLocaleString("en")}` : ""].filter(Boolean).join(" · ");
  const items = new Map(plan.items.map((item) => [item.id, item]));
  return {
    summary,
    sections: sections.flatMap((section) => {
      const these = outcomes.flatMap((each) => {
        const item = items.get(each.id);
        return item && section.holds(item) ? [{ item, each }] : [];
      });
      if (these.length === 0) return [];
      return [
        {
          title: section.done,
          file: section.file,
          items: these.map(({ item, each }) => ({
            words: describe(item),
            outcome: each.outcome,
            note: shownOrNull(each.outcome === "not_brought_in" ? `Not brought in: ${each.detail ?? "it couldn't be"}` : each.outcome === "already_there" ? "Already in hubnx Agent" : each.detail),
          })),
        },
      ];
    }),
  };
}

function shownOrNull(text: string | null): string | null {
  return text === null ? null : shown(text);
}

/**
 * An import's preview as the person reads it, in one place for the command's file and the app's screen (v1-step4.md
 * › 4a): each section with what it's for and its items' words, what's left behind, and every file accounted for.
 */
export type PreviewView = {
  readonly title: string;
  /** "Made today at 8:22 PM from ~/.openclaw. Nothing has been changed yet, there or in hubnx Agent." */
  readonly made: string;
  readonly sections: readonly {
    readonly title: string;
    readonly note: string;
    /** For a memory file: the room left, and what the lines ticked to start with take. */
    readonly room: string | null;
    readonly items: readonly { readonly id: string; readonly words: string; readonly from: string; readonly ticked: boolean; readonly why: string | null }[];
  }[];
  readonly leftBehind: readonly { readonly what: string; readonly why: string }[];
  readonly files: { readonly summary: string; readonly notCopied: string | null; readonly unreadable: readonly string[]; readonly all: readonly { readonly path: string; readonly kept: string; readonly note: string | null }[] };
  readonly alreadyImported: string | null;
};

const keptWords: Readonly<Record<ImportPlan["files"][number]["kept"], string>> = { archived: "copied into the import's archive", not_copied: "read, not copied (it holds keys)", read_in_place: "read where it is", unreadable: "couldn't be read" };


export function previewView(plan: ImportPlan, context: Pick<PreviewContext, "room" | "timeZone" | "now">): PreviewView {
  const room = context.room;
  const archived = plan.files.filter((file) => file.kept === "archived").length;
  const inPlace = plan.files.filter((file) => file.kept === "read_in_place").length;
  const notCopied = plan.files.filter((file) => file.kept === "not_copied");
  const where = [archived > 0 ? `${archived.toLocaleString("en")} copied unchanged into this import's archive` : "", inPlace > 0 ? `${inPlace.toLocaleString("en")} read where they are (your download stays as it is)` : ""].filter(Boolean).join("; ");
  return {
    title: `Bringing in ${sourceTitles[plan.source]}`,
    // In the person's zone and clock, as every time hubnx Agent shows (v1-step4.md › Review of 4a and 4b).
    made: `Made ${describeWhen(new Date(plan.madeAt), context.timeZone, context.now)} from ${plan.source === "memory" ? "the answer you pasted" : placeShown(Object.values(plan.roots)[0] ?? "")}. Nothing has been changed yet, there or in hubnx Agent.`,
    sections: sections.flatMap((section) => {
      const items = plan.items.filter(section.holds);
      if (items.length === 0) return [];
      const file = section.file;
      const takes = items.filter((item) => item.starts === "ticked").reduce((sum, item) => sum + (item.becomes.kind === "memory_line" ? item.becomes.line.length + 3 : 0), 0);
      return [
        {
          title: section.title,
          note: section.note,
          room: file ? `Room left in ${file}: ${room[file].toLocaleString("en")} characters; the lines ticked below take about ${takes.toLocaleString("en")}.` : null,
          items: items.map((item) => ({ id: item.id, words: describe(item), from: item.from, ticked: item.starts === "ticked", why: item.why })),
        },
      ];
    }),
    leftBehind: plan.leftBehind.map((left) => ({ what: shown(left.what), why: shown(left.why) })),
    files: {
      summary: `${plan.files.length === 1 ? "1 file" : `${plan.files.length.toLocaleString("en")} files`} read${where ? `: ${where}` : ""}.`,
      notCopied: notCopied.length > 0 ? `Read for settings and keys, and not copied, since they hold keys: ${notCopied.map((file) => file.relative).join(", ")}.` : null,
      unreadable: plan.files.filter((file) => file.kept === "unreadable").map((file) => `Couldn't be read: ${file.relative} (${file.note ?? "unreadable"})`),
      all: plan.files.map((file) => ({ path: file.relative, kept: keptWords[file.kept], note: file.note })),
    },
    alreadyImported: plan.alreadyImported > 0 ? `${plan.alreadyImported.toLocaleString("en")} things an earlier import already brought in are left out.` : null,
  };
}

export function renderPreview(plan: ImportPlan, context: PreviewContext): string {
  const view = previewView(plan, context);
  const out: string[] = [
    `# ${view.title}`,
    "",
    view.made,
    "",
    `Tick what to bring in (\`[x]\`) and untick what to leave (\`[ ]\`), save this file, then run \`${context.applyCommand}\`. Only the boxes are read: to change a line's words, bring it in and edit it in hubnx Agent's memory afterwards.`,
  ];
  for (const section of view.sections) {
    out.push("", `## ${section.title}`, "", section.note);
    if (section.room) out.push(section.room);
    out.push("");
    for (const item of section.items) out.push(`- [${item.ticked ? "x" : " "}] (${item.id}) ${item.words}${item.why ? ` — starts unticked: ${item.why}` : ""}`);
  }
  if (view.leftBehind.length > 0) {
    out.push("", "## Left behind", "", "Not brought in, each with why. The other app's files stay as they are.", "");
    for (const left of view.leftBehind) out.push(`- ${left.what}: ${left.why}`);
  }
  out.push("", "## Files read", "", view.files.summary);
  if (view.files.notCopied) out.push(view.files.notCopied);
  for (const line of view.files.unreadable) out.push(`- ${line}`);
  if (view.alreadyImported) out.push("", view.alreadyImported);
  return `${out.join("\n")}\n`;
}

const tickLine = /^\s*[-*]\s+\[([ xX])\]\s+\(([a-z]+\d+)\)/;

/** The ids the person left ticked, or what's wrong with the file in words they can act on. */
export function readTicks(text: string, plan: ImportPlan): { readonly ticked: ReadonlySet<string> } | { readonly problem: string } {
  const known = new Set(plan.items.map((item) => item.id));
  const seen = new Map<string, boolean>();
  for (const line of text.split("\n")) {
    const match = tickLine.exec(line);
    if (!match) continue;
    const [, box, id] = match;
    if (!known.has(id!)) return { problem: `The line marked (${id}) isn't one of this import's: make a new preview if the file was mixed up.` };
    if (seen.has(id!)) return { problem: `The line marked (${id}) is there twice: keep one.` };
    seen.set(id!, box !== " ");
  }
  const missing = [...known].filter((id) => !seen.has(id));
  if (missing.length > 0) return { problem: `${missing.length === 1 ? "A line is" : `${missing.length} lines are`} missing from the preview (${missing.slice(0, 5).map((id) => `(${id})`).join(", ")}): untick a line instead of deleting it, or make a new preview.` };
  return { ticked: new Set([...seen].filter(([, ticked]) => ticked).map(([id]) => id)) };
}
