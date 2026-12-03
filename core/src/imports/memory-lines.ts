// Another agent's memory file (USER.md, MEMORY.md) as candidate lines for hubnx Agent's memory, every source line
// accounted for (docs/port/imports.md › 9): a fact or directive becomes one line; headings, blank lines, settings
// at the top and code blocks are the file's structure; the other app's own template text is left behind; a line
// too long for memory is kept in the archive only.

import { fingerprintOf } from "./source-files.ts";

export type MemoryLines = {
  /** One per fact: the text, the source line it starts on, and how many source lines it took. */
  readonly candidates: readonly { readonly line: string; readonly at: number; readonly lines: number }[];
  /** Source lines that are the file's structure: headings, blank lines, settings at the top, code blocks. */
  readonly structure: number;
  /** Source lines that are the other app's own template text. */
  readonly template: number;
  /** Source lines inside code blocks: code or examples, not facts; reported, kept in the archive. */
  readonly inCode: number;
  /** Source lines in tables: rows aren't one fact each; reported, kept in the archive. */
  readonly inTable: number;
  readonly tooLong: readonly { readonly at: number; readonly characters: number; readonly lines: number }[];
  /** Every source line, for the sum: candidates' and too-long lines, structure, template, code and tables add up to it. */
  readonly total: number;
};

/** Longer than this, a "line" is a paragraph or a pasted document, not one memory line. */
export const longestMemoryLine = 500;

/** A line as compared with a template's: no list marker, no emphasis marks, spaces collapsed, case folded. */
export function templateKeyOf(line: string): string {
  return fingerprintOf(
    line
      .replace(/^\s*(?:[-*+\u2022\u2013\u2014\u00b7]|\d+[.)])\s+/, "")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase(),
  ).slice(0, 16);
}

/**
 * Splits a memory file into candidate lines. A list item is one candidate (its indented continuation joined to it);
 * other text is one candidate per paragraph (lines joined until a blank line); with `onePerLine`, every line is one.
 * Markers: -, *, +, •, –, —, ·, and "1." or "1)".
 */
export function memoryLinesOf(text: string, templateKeys: ReadonlySet<string>, options: { readonly onePerLine?: boolean } = {}): MemoryLines {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const candidates: { line: string; at: number; lines: number }[] = [];
  const tooLong: { at: number; characters: number; lines: number }[] = [];
  let structure = 0;
  let template = 0;
  let inCode = 0;
  let inTable = 0;
  let open: { parts: string[]; at: number } | null = null;
  const close = () => {
    if (!open) return;
    const joined = open.parts.join(" ").replace(/\s+/g, " ").trim();
    // A lone marker or rule ("-", "…") says nothing: structure.
    if (!/[\p{L}\p{N}]/u.test(joined)) structure += open.parts.length;
    else if (joined.length > longestMemoryLine) tooLong.push({ at: open.at, characters: joined.length, lines: open.parts.length });
    else candidates.push({ line: joined, at: open.at, lines: open.parts.length });
    open = null;
  };
  let index = 0;
  // Settings at the top (`---` … `---`), only when what's between really is settings ("name: value" lines, and
  // their indented or listed values): a file that starts with a rule keeps its facts (the 9a review).
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, at) => at > 0 && line.trim() === "---");
    const between = end > 0 ? lines.slice(1, end) : [];
    if (end > 0 && between.every((line) => line.trim() === "" || /^[A-Za-z0-9_-]+\s*:/.test(line) || /^\s+\S/.test(line))) {
      structure += end + 1;
      index = end + 1;
    }
  }
  let fence: string | null = null;
  for (; index < lines.length; index++) {
    const raw = lines[index]!;
    const trimmed = raw.trim();
    const at = index + 1;
    if (fence !== null) {
      if (trimmed.startsWith(fence)) {
        fence = null;
        structure++;
      } else inCode++;
      continue;
    }
    const fenceOpen = /^(`{3,}|~{3,})/.exec(trimmed);
    // A code block only when it's closed further down: an unclosed fence would hide every fact after it.
    if (fenceOpen && lines.slice(index + 1).some((line) => line.trim().startsWith(fenceOpen[1]!))) {
      close();
      structure++;
      fence = fenceOpen[1]!;
      continue;
    }
    if (fenceOpen) {
      close();
      structure++;
      continue;
    }
    if (trimmed === "" || /^#{1,6}\s/.test(trimmed) || /^<!--.*-->$/.test(trimmed) || /^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      close();
      structure++;
      continue;
    }
    if (/^\|.*\|$/.test(trimmed)) {
      close();
      // A pasted answer's table: each row one fact ("Mum, 12 March"), its header and rule lines structure. In a
      // file, rows are counted and reported, never lost without a word (the 9c review).
      const cells = trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
      const rule = cells.every((cell) => /^:?-{2,}:?$/.test(cell));
      const header = /^\|.*\|$/.test(lines[index + 1]?.trim() ?? "") && lines[index + 1]!.trim().slice(1, -1).split("|").every((cell) => /^\s*:?-{2,}:?\s*$/.test(cell));
      if (options.onePerLine && (rule || header)) structure++;
      else if (options.onePerLine) candidates.push({ line: cells.filter((cell) => cell !== "").join(", "), at, lines: 1 });
      else inTable++;
      continue;
    }
    if (templateKeys.has(templateKeyOf(trimmed))) {
      close();
      template++;
      continue;
    }
    // A list marker with nothing after it: an empty item.
    if (/^(?:[-*+\u2022\u2013\u2014\u00b7]|\d+[.)])$/.test(trimmed)) {
      close();
      structure++;
      continue;
    }
    const item = /^(?:[-*+\u2022\u2013\u2014\u00b7]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (item) {
      close();
      open = { parts: [item[1]!], at };
      continue;
    }
    // An indented line continues the list item or paragraph above it; any other line starts or continues a paragraph.
    // A pasted answer is one fact a line, however it's marked (the second review: unmarked lines merged into one).
    if (open && !options.onePerLine && (/^\s/.test(raw) || !/^(?:[-*+\u2022\u2013\u2014\u00b7]|\d+[.)])\s/.test(trimmed))) {
      (open as { parts: string[] }).parts.push(trimmed);
      continue;
    }
    close();
    open = { parts: [trimmed], at };
  }
  close();
  return { candidates, structure, template, inCode, inTable, tooLong, total: lines.length };
}
