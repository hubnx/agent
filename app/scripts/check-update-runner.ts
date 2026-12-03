/**
 * Step 6's proof on Linux and Windows (docs/decisions/v1-step6.md › The proof), on GitHub's free runners, as
 * check-update.ts is on the Mac: an older and a newer copy packaged there, both reading their updates from a server
 * there; the older installed as a person does (the AppImage kept in a folder of its own; the per-user installer run
 * silently) and opened; the line; Restart to update; the newer in place; opened again, What's new with its Go back
 * hint; Go back from Settings › About; the older in place again. Its own data folder, a scripted model on LM Studio's
 * address (port 1234), ports 4152 (the feed) and 4153 (the window's DevTools). Results in surehand/local/update-check/.
 *
 *   linux:   pnpm build && xvfb-run -a node scripts/check-update-runner.ts linux
 *   windows: pnpm build && node scripts/check-update-runner.ts windows
 */
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, openSync, statSync } from "node:fs";
import { appendFile, chmod, copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import type { ReleaseNote } from "../src/shared/release-notes.ts";
import { local } from "./app-run.ts";
import { fuseProblems } from "./fuse-check.ts";
import { packageApp } from "./package.ts";
import { makeUpdateKeys } from "../electron/update-signature.ts";
import { standInModel } from "./stand-in-model.ts";
import { defaultDataFolder } from "@surehand/core/running";

const system = process.argv[2];
if (system !== "linux" && system !== "windows") throw new Error("node scripts/check-update-runner.ts linux | windows");
const target = system === "linux" ? "linux-x64" : "win-x64";
const older = "0.0.2";
const newer = "0.0.3";
const notes: readonly ReleaseNote[] = [
  { version: newer, lines: ["The newer copy, made by the update check."] },
  { version: older, lines: ["The older copy, made by the update check."] },
];
const feedPort = 4152;
const windowPort = 4153;
const folder = path.join(local, "update-check");
// The check build's own data folder, where it keeps its data with nothing set: Windows' installer relaunches the new
// version through the shell, which passes on none of this check's environment, so a folder named by SUREHAND_DATA
// would never be the relaunched copy's. Never a real hubnx Agent's (P16); a runner's throwaway machine.
const dataFolder = defaultDataFolder({ ...process.env, SUREHAND_DATA: "" }, process.platform, "check_build");
const copies = path.join(folder, "copies");
const programs = path.join(process.env["LOCALAPPDATA"] ?? path.join(homedir(), "AppData", "Local"), "Programs");

// A check build is its own app, "hubnx Agent Check" (P16): a real hubnx Agent on the machine is never touched.
const program = "hubnx Agent Check.exe";

/** Where Windows' per-user installer put the check build: the folder under Programs that holds its program. */
async function installedFolder(): Promise<string | null> {
  for (const entry of await readdir(programs).catch(() => [] as string[])) if (existsSync(path.join(programs, entry, program))) return path.join(programs, entry);
  return null;
}

/** Whether the check build is open (its relaunches are checked, never assumed: P9). */
function openNow(): boolean {
  try {
    if (system === "windows") return execFileSync("tasklist", ["/FI", `IMAGENAME eq ${program}`], { encoding: "utf8" }).includes(program);
    execFileSync("pgrep", ["-f", "hubnx-agent-check"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const log = path.join(folder, "logs", `${system}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);

async function report(line: string): Promise<void> {
  console.log(line);
  await appendFile(log, `${line}\n`);
}

async function waitFor(what: string, seconds: number, done: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) if (await done()) return;
  throw new Error(`TIMED_OUT: ${what} after ${seconds} s`);
}

function serve(root: string, port: number) {
  const server = createServer((request, response) => {
    const file = path.join(root, decodeURIComponent((request.url ?? "/").split("?")[0]!));
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) return void response.writeHead(404).end();
    const size = statSync(file).size;
    const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Number(range[2]) : size - 1;
      response.writeHead(206, { "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      return void createReadStream(file, { start, end }).pipe(response);
    }
    response.writeHead(200, { "content-length": size });
    createReadStream(file).pipe(response);
  });
  server.listen(port, "127.0.0.1");
  return { close: () => server.close() };
}

/** The version of the copy in place: Windows' program's own, or the AppImage's file name. */
async function versionInPlace(): Promise<string | null> {
  if (system === "windows") {
    const folder = await installedFolder();
    if (!folder) return null;
    const programPath = path.join(folder, program);
    try {
      // Missing for a moment while the installer replaces it: no version yet, nothing printed.
      return execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${programPath}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      return null;
    }
  }
  return null;
}

async function appImagesInPlace(): Promise<string[]> {
  return (await readdir(copies).catch(() => [] as string[])).filter((name) => name.endsWith(".AppImage")).sort();
}

async function stopAll(): Promise<void> {
  const kill = (force: boolean) => {
    try {
      if (system === "windows") execFileSync("taskkill", ["/IM", program, "/F", "/T"], { stdio: "ignore" });
      // The AppImages' own processes only: the repo's path has "surehand" in it too, this check's among them.
      else for (const pattern of ["hubnx-agent-check", "update-check/copies/hubnx-agent"]) execFileSync("sh", ["-c", `pkill ${force ? "-9 " : ""}-f '${pattern}' || true`], { stdio: "ignore" });
    } catch {
      // none open
    }
  };
  kill(false);
  // Gone before anything opens again: a copy still quitting holds the DevTools port and the single-instance lock.
  for (let tries = 0; tries < 20 && openNow(); tries++) await new Promise((resolve) => setTimeout(resolve, 500));
  if (openNow()) kill(true);
  for (let tries = 0; tries < 10 && openNow(); tries++) await new Promise((resolve) => setTimeout(resolve, 500));
}

/** Opens the copy in place with its window's DevTools port and the check's data folder. */
async function openInPlace(run: string): Promise<Page> {
  const windowsFolder = system === "windows" ? await installedFolder() : null;
  if (system === "windows" && !windowsFolder) throw new Error(`NOT_INSTALLED: no hubnx Agent.exe under ${programs}`);
  const opening = windowsFolder ? path.join(windowsFolder, program) : path.join(copies, (await appImagesInPlace())[0]!);
  const output = openSync(path.join(folder, `app-output-${run}.txt`), "a");
  const opened = spawn(opening, [`--remote-debugging-port=${windowPort}`, "--background", ...(system === "linux" ? ["--no-sandbox"] : [])], { detached: true, stdio: ["ignore", output, output], env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "ELECTRON_RUN_AS_NODE" && name !== "SUREHAND_DATA")) });
  opened.unref();
  let page: Page | null = null;
  await waitFor("the window's DevTools", 90, async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${windowPort}`).catch(() => null);
    page = browser?.contexts().flatMap((context) => context.pages()).find((each) => each.url().endsWith("index.html")) ?? null;
    return page !== null;
  });
  return page!;
}

for (const entry of await readdir(folder).catch(() => [])) if (entry !== "logs") await rm(path.join(folder, entry), { recursive: true, force: true });
await mkdir(path.dirname(log), { recursive: true });
const feedUrl = `http://127.0.0.1:${feedPort}/`;
const checkSigningKey = makeUpdateKeys().privateKey;
const olderBuild = await packageApp(target, { kind: "check", macSigning: "unsigned", version: older, feedUrl, output: path.join(folder, "older"), notes, signingKey: checkSigningKey });
const newerBuild = await packageApp(target, { kind: "check", macSigning: "unsigned", version: newer, feedUrl, output: path.join(folder, "newer"), notes, signingKey: checkSigningKey });
// Fuses set as hubnx Agent ships them (P1).
const fuses = await fuseProblems(system === "windows" ? path.join(newerBuild, "win-unpacked", program) : path.join(newerBuild, "linux-unpacked", "hubnx-agent-check"));
if (fuses.length > 0) throw new Error(`FUSES_OPEN: ${fuses.join(", ")}`);
await mkdir(path.dirname(log), { recursive: true });
await report("fuses: set as hubnx Agent ships them");
await rm(dataFolder, { recursive: true, force: true });
await mkdir(dataFolder, { recursive: true });
await writeFile(path.join(dataFolder, "settings.json"), JSON.stringify({ route: "lmstudio", model: "scripted", monthlyCapUsd: 10, timeZone: "America/Los_Angeles", toolsFolder: path.join(folder, "tools"), conversation: 1 }));

// Installed as a person does.
if (system === "windows") {
  execFileSync(path.join(olderBuild, `hubnx-agent-${older}-win-x64.exe`), ["/S"]);
  await waitFor("the installer to put hubnx Agent in place", 120, async () => (await installedFolder()) !== null);
  await report(`installed in ${await installedFolder()}`);
}
else {
  await mkdir(copies, { recursive: true });
  const image = path.join(copies, `hubnx-agent-${older}-linux-x64.AppImage`);
  await copyFile(path.join(olderBuild, `hubnx-agent-${older}-linux-x64.AppImage`), image);
  await chmod(image, 0o755);
}
const server = serve(newerBuild, feedPort);
const model = await standInModel();
let failed = false;
try {
  let page = await openInPlace("older");
  const line = page.locator('[data-notice="update"]');
  await line.getByText(`hubnx Agent ${newer} is ready`).waitFor({ timeout: 300_000 });
  await report(`the line: ${(await line.innerText()).split("\n")[0]}`);
  await page.screenshot({ path: path.join(folder, `${system}-line.png`) }).catch(() => undefined);
  await line.getByRole("button", { name: "Restart to update" }).click();
  if (system === "windows") await waitFor(`version ${newer} in place`, 240, async () => (await versionInPlace())?.startsWith(newer) === true);
  else await waitFor(`the ${newer} AppImage in place of the older`, 240, async () => (await appImagesInPlace()).join() === `hubnx-agent-${newer}-linux-x64.AppImage`);
  // The updater's relaunch, checked: the newer copy is open (P9).
  await waitFor("the newer copy open after the update", 60, openNow);
  // And started on this data: it took over the restart record (cleared at its start), so the record is never left
  // for a later open to find.
  const restartRecord = async () => (JSON.parse(await readFile(path.join(dataFolder, "app", "updates.json"), "utf8").catch(() => "{}")) as { restart?: unknown }).restart ?? null;
  await waitFor("the newer copy to take over the restart", 90, async () => (await restartRecord()) === null);
  await report(`updated ${older} → ${newer}, and the newer copy opened on this data`);
  await stopAll();
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  page = await openInPlace("newer");
  const whatsNew = page.locator('[data-notice="whats-new"]');
  await whatsNew.waitFor({ timeout: 60_000 });
  const said = await whatsNew.innerText();
  if (!said.includes(`What's new in hubnx Agent ${newer}`) || !said.includes(`You can go back to ${older}`)) throw new Error(`WHATS_NEW_WRONG: ${said}`);
  await report(`What's new: ${said.replace(/\n+/g, " · ")}`);
  await page.locator("#open-settings").click();
  const settings = page.locator("dialog#settings");
  await settings.getByRole("button", { name: `Go back to ${older}` }).click();
  await report(`Go back's question: ${(await settings.locator(".settings-confirm").innerText()).replace(/\n+/g, " · ")}`);
  await page.screenshot({ path: path.join(folder, `${system}-go-back.png`) }).catch(() => undefined);
  await settings.locator(".settings-confirm").getByRole("button", { name: "Go back" }).click();
  if (system === "windows") await waitFor(`version ${older} in place again`, 180, async () => (await versionInPlace())?.startsWith(older) === true);
  else await waitFor(`the ${older} AppImage back in place`, 180, async () => (await appImagesInPlace()).join() === `hubnx-agent-${older}-linux-x64.AppImage`);
  const record = JSON.parse(await readFile(path.join(dataFolder, "app", "updates.json"), "utf8")) as { skipped?: string };
  if (record.skipped !== newer) throw new Error(`GO_BACK_UNRECORDED: ${JSON.stringify(record)}`);
  await waitFor("the older copy open after going back", 60, openNow);
  await report(`went back ${newer} → ${older}, ${newer} recorded as skipped, and the older copy opened`);
  // The AppImage's own sandbox, by hubnx Agent's code (P2, P6): it runs where it can, or says what's needed.
  if (system === "linux") {
    await stopAll();
    const image = path.join(copies, (await appImagesInPlace())[0]!);
    const said = (() => {
      try {
        return execFileSync(image, ["--sandbox-self-test", "--no-sandbox"], { encoding: "utf8", timeout: 60_000 });
      } catch (error) {
        return String((error as { stdout?: string }).stdout ?? error);
      }
    })();
    const line = said.split("\n").find((each) => each.startsWith("surehand_sandbox_self_test")) ?? said.trim().slice(0, 300);
    if (!/ran: exit 0|install hubnx Agent's \.deb/.test(line)) throw new Error(`APPIMAGE_SANDBOX_UNSAID: ${line}`);
    await report(`the AppImage's sandbox: ${line}`);
  }
} catch (error) {
  failed = true;
  await report(`FAILED: ${String(error)}`);
} finally {
  await stopAll();
  server.close();
  model.close();
}
process.exit(failed ? 1 : 0);
