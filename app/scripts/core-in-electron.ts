/**
 * v1 step 1's proof that the core runs inside the app (docs/decisions/v1-app.md › Built in order): the core's whole
 * test suite, run by Electron's own Node (ELECTRON_RUN_AS_NODE), which is what the core's process runs on. Output
 * into surehand/local/test-runs/core-in-electron.txt.
 */
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { appFolder, electronProgram } from "./start.ts";

const core = path.resolve(appFolder, "..", "core");
// The package's own command file, beside its package.json (not one of its exports).
const vitest = path.join(path.dirname(createRequire(path.join(core, "package.json")).resolve("vitest/package.json")), "vitest.mjs");
const out = path.resolve(appFolder, "..", "local", "test-runs");
await mkdir(out, { recursive: true });
const log = createWriteStream(path.join(out, "core-in-electron.txt"));
const child = spawn(electronProgram(), [vitest, "run"], { cwd: core, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
log.write(`Electron ${electronProgram()}\n`);
for (const stream of [child.stdout, child.stderr]) {
  stream.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk);
    log.write(chunk);
  });
}
const code = await new Promise<number>((resolve) => child.on("exit", (exitCode) => resolve(exitCode ?? 1)));
log.end();
process.exit(code);
