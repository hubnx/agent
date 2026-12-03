// Writes core/src/imports/openclaw-template-lines.json: a short fingerprint of every line of OpenClaw's workspace
// templates, so an import recognizes a line the person never wrote (docs/port/imports.md › 6). Two sources, since a
// release's templates differ from main's: the pinned copy (docs/reference/templates at the pinned commit), and the
// release 2026.11.3's (the same folder at OpenClaw's tag v2026.11.3, a copy kept under local/ when the real-install
// workflow was written; its path is in `sources` below). Reads them as data; runs nothing of OpenClaw's.
//
//   pnpm exec node scripts/openclaw-template-lines.ts
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { templateKeyOf } from "../core/src/imports/memory-lines.ts";

const root = join(import.meta.dirname, "..");
const commit = (await readFile(join(root, "scripts", "upstream-commit.txt"), "utf8")).trim();
const sources = [
  { name: `main at ${commit.slice(0, 8)}`, folder: join(root, "local", "upstream", "openclaw", "docs", "reference", "templates") },
  { name: "release 2026.11.3", folder: join(root, "local", "research", "openclaw-real-install-sources", "tag-v2026.11.3", "docs", "reference", "templates") },
];
const keys = new Set<string>();
const read: { name: string; files: string[] }[] = [];
for (const source of sources) {
  if (!existsSync(source.folder)) throw new Error(`${source.name}'s templates aren't at ${source.folder}`);
  const files = (await readdir(source.folder)).filter((name) => name.endsWith(".md")).sort();
  for (const name of files) {
    for (const line of (await readFile(join(source.folder, name), "utf8")).split("\n")) {
      // Only lines with words: a blank line or a lone marker is structure anyway.
      if (/[\p{L}\p{N}]/u.test(line)) keys.add(templateKeyOf(line.trim()));
    }
  }
  read.push({ name: source.name, files });
}
const out = { sources: read, keys: [...keys].sort() };
await writeFile(join(root, "core", "src", "imports", "openclaw-template-lines.json"), `${JSON.stringify(out, null, 1)}\n`);
console.log(`${keys.size} template lines from ${read.map((source) => `${source.files.length} files of ${source.name}`).join(" and ")}`);
