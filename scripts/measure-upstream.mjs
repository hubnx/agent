#!/usr/bin/env node
// Measures OpenClaw's reference copy module by module, as CSV on stdout.
// The numbers behind docs/port/ledger.csv and docs/port/README.md come from this script.
//
//   node scripts/measure-upstream.mjs [path-to-openclaw] > local/upstream-size/<commit>.csv
//
// It only reads files: OpenClaw's code is untrusted here and is never run or imported.
// A file is counted by its newlines, and sorted into one kind (code, test, docs, data) by its path;
// the rules are below so a newcomer can see why a number is what it is.

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const upstreamRoot = resolve(process.argv[2] ?? join(here, "..", "upstream", "openclaw"));
if (!existsSync(join(upstreamRoot, ".git"))) {
  console.error(`measure-upstream: no git checkout at ${upstreamRoot}; run scripts/upstream.sh fetch first`);
  process.exit(1);
}

const codeExtensions = new Set([
  "ts", "tsx", "mts", "cts", "js", "mjs", "cjs", "jsx", "swift", "kt", "kts", "rs", "py", "go",
  "sh", "rb", "ps1", "css", "html", "c", "h", "m", "sql", "qml",
]);
const dataExtensions = new Set([
  "json", "jsonl", "yaml", "yml", "toml", "xml", "svg", "csv", "plist", "strings", "xcstrings", "lock", "snap",
]);
const docExtensions = new Set(["md", "mdx", "txt"]);
const testPath =
  /(\.(test|spec|e2e)\.|\.test-(api|support|helpers)\.|\/(test|tests|__tests__|fixtures?|test-support|testdata|qa)\/|Tests\/)/;

function kindOf(path) {
  const top = path.split("/")[0];
  const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  if (top === "test" || top === "qa" || testPath.test(path)) return "test";
  if (top === "docs" || docExtensions.has(extension)) return "docs";
  if (path.includes("generated") || dataExtensions.has(extension)) return "data";
  if (codeExtensions.has(extension)) return "code";
  return "data";
}

// The module a file belongs to: one row of the ledger.
function moduleOf(path) {
  const parts = path.split("/");
  const [top, second] = parts;
  if (parts.length === 1) return { area: "repo", module: "(root files)" };
  if (top === "src") return { area: "core", module: parts.length === 2 ? "src/(files)" : `src/${second}` };
  if (top === "extensions") return { area: "extension", module: parts.length === 2 ? "extensions/(files)" : `extensions/${second}` };
  if (top === "apps") return { area: "app", module: `apps/${second}` };
  if (top === "packages") return { area: "package", module: parts.length === 2 ? "packages/(files)" : `packages/${second}` };
  if (top === "crates") return { area: "crate", module: parts.length === 2 ? "crates/(files)" : `crates/${second}` };
  if (top === "skills") return { area: "bundled-skill", module: parts.length === 2 ? "skills/(files)" : `skills/${second}` };
  if (top === "ui") return { area: "ui", module: "ui" };
  return { area: "repo", module: top };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function skillDescription(folder) {
  try {
    const text = readFileSync(join(folder, "SKILL.md"), "utf8");
    const match = text.match(/^description:\s*["']?(.+?)["']?\s*$/m);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function describe(module) {
  const folder = join(upstreamRoot, module);
  if (module.startsWith("extensions/")) {
    const manifest = readJson(join(folder, "openclaw.plugin.json"));
    if (manifest) return { category: (manifest.categories ?? []).join(" "), description: manifest.description ?? "" };
  }
  if (module.startsWith("skills/")) return { category: "skill", description: skillDescription(folder) };
  const packageJson = readJson(join(folder, "package.json"));
  return { category: "", description: packageJson?.description ?? "" };
}

const listing = execFileSync("git", ["-C", upstreamRoot, "ls-files", "-z"], { maxBuffer: 1 << 28 })
  .toString("utf8")
  .split("\0")
  .filter(Boolean);

const rows = new Map();
for (const path of listing) {
  let lines = 0;
  try {
    const bytes = readFileSync(join(upstreamRoot, path));
    for (const byte of bytes) if (byte === 10) lines++;
  } catch {
    continue; // a submodule or a broken link: nothing to count
  }
  const { area, module } = moduleOf(path);
  const row = rows.get(module) ?? { area, module, code: 0, test: 0, docs: 0, data: 0, files: 0 };
  row[kindOf(path)] += lines;
  row.files++;
  rows.set(module, row);
}

const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
console.log("area,module,category,description,code_lines,test_lines,doc_lines,data_lines,files");
for (const row of [...rows.values()].sort((a, b) => b.code - a.code)) {
  const { category, description } = describe(row.module);
  console.log(
    [row.area, row.module, category, description, row.code, row.test, row.docs, row.data, row.files]
      .map((value, index) => (index < 4 ? quote(value) : value))
      .join(","),
  );
}
