#!/usr/bin/env node
/**
 * Fails when public words (the README, the site, a store listing, a video's title and description) say a feature works
 * before the released download has it, unless they name the version it arrives in. It runs unreleased-claims.mjs with
 * the list of features merged but not yet released, docs/later.txt, and the released version, app/package.json's: the
 * version the release step sets and the download links point at.
 *
 * Why a wrapper: the version written into package.json's scripts would be a second copy to keep in step, and a shell's
 * `$(…)` doesn't run in Windows' cmd.
 *
 *   node scripts/public-words.mjs <file or folder>...
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Not import.meta.dirname: a bare `node` here may be older than the Node 24 pnpm runs.
const scripts = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(scripts, "../app/package.json"), "utf8"));
const run = spawnSync(
  process.execPath,
  [path.join(scripts, "unreleased-claims.mjs"), "--later", path.join(scripts, "../docs/later.txt"), "--released", version, ...process.argv.slice(2)],
  { stdio: "inherit" },
);
if (run.error) throw run.error;
process.exit(run.status ?? 1);
