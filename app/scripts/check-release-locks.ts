/**
 * Step 6's review, P1 and P5, proven on a release build (GitHub's Ubuntu, where nothing reaches anyone's screen): a
 * release AppImage, signed with a throwaway key for the run, has its fuses set; opened with a DevTools port it never
 * answers one; and ELECTRON_RUN_AS_NODE never makes it run as plain Node. So no program running as the person can
 * drive hubnx Agent or run code as it. Results in surehand/local/release-locks/.
 *
 *   pnpm build && xvfb-run -a node scripts/check-release-locks.ts
 */
import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { local } from "./app-run.ts";
import { fuseProblems } from "./fuse-check.ts";
import { linuxProgramNames, packageApp } from "./package.ts";
import { makeUpdateKeys } from "../electron/update-signature.ts";

const out = path.join(local, "release-locks");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
let failed = false;
const check = (passed: boolean, what: string) => {
  const line = `${passed ? "PASS" : "FAIL"}: ${what}`;
  console.log(line);
  lines.push(line);
  if (!passed) failed = true;
};
try {
  const build = await packageApp("linux-x64", { kind: "release", macSigning: "unsigned", signingKey: makeUpdateKeys().privateKey, output: path.join(out, "build") });
  const program = linuxProgramNames.release;
  const fuses = await fuseProblems(path.join(build, "linux-unpacked", program));
  check(fuses.length === 0, `the release build's fuses are set${fuses.length > 0 ? ` (open: ${fuses.join(", ")})` : ""}`);
  const image = path.join(build, (await readdir(build)).find((name) => name.endsWith(".AppImage"))!);
  await chmod(image, 0o755);
  const data = await mkdtemp(path.join(tmpdir(), "surehand-locks-"));
  // --no-sandbox: Chromium's own sandbox, which an AppImage can't set up on GitHub's Ubuntu (the update check's reason).
  const opened = spawn(image, ["--remote-debugging-port=4154", "--background", "--no-sandbox"], { detached: true, stdio: "ignore", env: { ...process.env, SUREHAND_DATA: data } });
  opened.unref();
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  // It must really be open, a window drawn, or a port never answered proves nothing.
  // An AppImage runs from its own mount, /tmp/.mount_ and its file name's first six letters (the AppImage runtime's rule).
  const mount = `\\.mount_${path.basename(image).slice(0, 6)}`;
  const windowDrawn = await promisify(execFile)("sh", ["-c", `pgrep -f '${mount}.*--type=renderer'`]).then(() => true, () => false);
  check(opened.exitCode === null && windowDrawn, "the release build opened, its window drawn");
  const answered = await fetch("http://127.0.0.1:4154/json/version", { signal: AbortSignal.timeout(3_000) }).then(() => true, () => false);
  check(!answered, "opened with a DevTools port, the release build never answers one");
  try {
    process.kill(-opened.pid!, "SIGKILL");
  } catch {
    // already gone
  }
  const asNode = await promisify(execFile)(image, ["-e", "console.log('ran-as-node')", "--no-sandbox"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", SUREHAND_DATA: data }, timeout: 15_000 }).then((result) => result.stdout, (error: { stdout?: string }) => error.stdout ?? "");
  check(!asNode.includes("ran-as-node"), "ELECTRON_RUN_AS_NODE never makes it run as plain Node");
  await promisify(execFile)("sh", ["-c", `pkill -f 'linux-unpacked/${program}|${mount}' || true`]).catch(() => undefined);
  await rm(data, { recursive: true, force: true });
} catch (error) {
  failed = true;
  lines.push(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.log(lines.at(-1));
} finally {
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
