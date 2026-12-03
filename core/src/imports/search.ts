// Searching what imports kept (notes, conversations): one full-text index per applied import, made once when it's
// applied, so a year of conversations is searched in milliseconds, not scanned. Words are split by memory's own rule
// (`termsOf`: accents and case ignored, Chinese, Japanese and Korean a character at a time), stored as plain terms
// for SQLite's full-text search to match exactly. Everything found is someone else's words (the tool says so).

import { access, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { termsOf } from "../memory/files.ts";
import type { KeptFile } from "./plan.ts";
import { importFolder, importsFolder } from "./plan.ts";

/** A passage longer than this is cut into parts, so one long message doesn't outweigh every short one. */
const longestPassage = 2_000;

function indexPath(dataFolder: string, id: string): string {
  return join(importFolder(dataFolder, id), "search.sqlite");
}

/** The passages of a kept file: its paragraphs, long ones cut. */
export function passagesOf(text: string): string[] {
  const passages: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const trimmed = paragraph.trim();
    // A heading alone is the file's structure, not something said.
    if (trimmed === "" || (/^#+\s/.test(trimmed) && !trimmed.includes("\n"))) continue;
    const characters = Array.from(trimmed);
    for (let start = 0; start < characters.length; start += longestPassage) passages.push(characters.slice(start, start + longestPassage).join(""));
  }
  return passages;
}

/** Makes (or makes again) an import's index from its kept files. Run again after a crash, it starts over. */
export async function indexKept(dataFolder: string, id: string, files: readonly KeptFile[]): Promise<number> {
  const path = indexPath(dataFolder, id);
  await rm(path, { force: true });
  const database = new DatabaseSync(path);
  let count = 0;
  try {
    database.exec("CREATE VIRTUAL TABLE passages USING fts5(terms, text UNINDEXED, file UNINDEXED, tokenize = 'unicode61 remove_diacritics 0')");
    const insert = database.prepare("INSERT INTO passages (terms, text, file) VALUES (?, ?, ?)");
    database.exec("BEGIN");
    for (const file of files) {
      const text = await readFile(join(importFolder(dataFolder, id), file.path), "utf8");
      for (const passage of passagesOf(text)) {
        insert.run(termsOf(passage).join(" "), passage, file.path);
        count++;
      }
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
  return count;
}

export async function removeIndex(dataFolder: string, id: string): Promise<void> {
  await rm(indexPath(dataFolder, id), { force: true });
}

export type ImportHit = { readonly importId: string; readonly file: string; readonly text: string };

/** The best passages for a question across every applied import, best first. */
export async function searchImports(dataFolder: string, query: string, limit = 10): Promise<ImportHit[]> {
  const terms = termsOf(query);
  if (terms.length === 0) return [];
  // Each term quoted, so nothing in a question is read as FTS5's own syntax.
  const match = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ");
  const ids = (await readdir(importsFolder(dataFolder)).catch(() => [] as string[])).filter((name) => /^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(name));
  const hits: (ImportHit & { readonly score: number })[] = [];
  for (const id of ids) {
    const path = indexPath(dataFolder, id);
    if (!(await access(path).then(() => true, () => false))) continue;
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = database.prepare("SELECT text, file, bm25(passages) AS score FROM passages WHERE passages MATCH ? ORDER BY score LIMIT ?").all(match, limit) as { text: string; file: string; score: number }[];
      for (const row of rows) hits.push({ importId: id, file: row.file, text: row.text, score: row.score });
    } finally {
      database.close();
    }
  }
  // bm25 is lower for better matches; scores from different indexes are close enough to merge for a top few.
  return hits.sort((a, b) => a.score - b.score).slice(0, limit).map(({ importId, file, text }) => ({ importId, file, text }));
}
