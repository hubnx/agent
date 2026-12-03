/**
 * Step 6's proof on the Mac (docs/decisions/v1-step6.md › The proof): an installed copy updates itself and goes back,
 * the whole way, on this Mac. It packages an older and a newer Intel copy, signed and notarized as a release is, both
 * reading their updates from a server here; installs the older from its disk image and opens it through macOS, in the
 * background, as a person does; sees the line and the newer's What's new; presses Restart to update; sees the newer in
 * place, still this user's, signed and accepted by macOS; opens it again and sees What's new with its Go back hint;
 * goes back from Settings › About; and sees the older in place again, never downloading the newer a second time.
 * Songbrew's check is the pattern. Its own data and files folders, a scripted model
 * on LM Studio's address (port 1234), ports 4152 (the feed) and 4153 (the window's DevTools). Refused where a real
 * hubnx Agent is installed. Into surehand/local/update-check (cleared but logs/, which stay). About half an hour, most of
 * it Apple's notary.
 *
 *   pnpm build && pnpm exec node scripts/check-update.ts
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import type { ReleaseNote } from "../src/shared/release-notes.ts";
import { local, screenWatcher, windowOwners } from "./app-run.ts";
import { fuseProblems } from "./fuse-check.ts";
import { packageApp, productNames } from "./package.ts";
import { makeUpdateKeys } from "../electron/update-signature.ts";
import { standInModel } from "./stand-in-model.ts";

const older = "0.0.2"; // below every real version, so neither copy can pass for a release
const newer = "0.0.3";
const notes: readonly ReleaseNote[] = [
  { version: newer, lines: ["The newer copy, made by the update check."] },
  { version: older, lines: ["The older copy, made by the update check."] },
];
const feedPort = 4152;
const windowPort = 4153;
const folder = path.join(local, "update-check");
// A check build is its own app, "hubnx Agent Check": a real hubnx Agent's caches and settings are never touched (P16).
const bundleName = `${productNames.check}.app`;
const installed = path.join(folder, "installed", bundleName);
const program = path.join(installed, "Contents", "MacOS", productNames.check);
const dataFolder = path.join(folder, "data");
const appOutput = path.join(folder, "app-output.txt");
const log = path.join(folder, "logs", `${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
// The check build is watched by its own name, in front and for any window on screen, Squirrel's reopening included
// (window-showing.ts): a name it doesn't have would never be seen.
const watcher = screenWatcher([productNames.check], { windowsOnScreen: true });

async function report(line: string): Promise<void> {
  console.log(line);
  await appendFile(log, `${line}\n`);
}

async function waitFor(what: string, seconds: number, done: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) if (await done()) return;
  throw new Error(`TIMED_OUT: ${what} after ${seconds} s`);
}

/** While Squirrel swaps the bundle, its Info.plist is briefly missing: no version yet. */
function installedVersion(): string {
  try {
    return execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", path.join(installed, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function openCopy(): number | null {
  try {
    return Number(execFileSync("pgrep", ["-f", program], { encoding: "utf8" }).split("\n")[0]);
  } catch {
    return null;
  }
}

/** The packaged app's own traces in this Mac's folders (its data is the check's own folder). */
async function clearAppTraces(): Promise<void> {
  const library = path.join(homedir(), "Library");
  for (const place of [path.join(library, "Caches", "hubnx-agent-check-updater"), path.join(library, "Caches", "com.hubnx.agent.check.ShipIt"), path.join(library, "Caches", "com.hubnx.agent.check"), path.join(library, "Preferences", "com.hubnx.agent.check.plist"), path.join(library, "Saved Application State", "com.hubnx.agent.check.savedState"), path.join(library, "HTTPStorages", "com.hubnx.agent.check")]) await rm(place, { recursive: true, force: true });
}

/** Opened by macOS, in the background (never taking the screen), as a person's copy: Squirrel then installs as this user. */
function openInstalled(): void {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "ELECTRON_RUN_AS_NODE"));
  execFileSync("open", ["-n", "-g", "-j", "--stdout", appOutput, "--stderr", appOutput, installed, "--args", `--remote-debugging-port=${windowPort}`, "--background"], { env: { ...environment, SUREHAND_DATA: dataFolder } });
}

async function appWindow(): Promise<Page> {
  let page: Page | null = null;
  await waitFor("the window's DevTools", 60, async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${windowPort}`).catch(() => null);
    page = browser?.contexts().flatMap((context) => context.pages()).find((each) => each.url().endsWith("index.html")) ?? null;
    return page !== null;
  });
  return page!;
}

/** The newer copy's feed and files, served as GitHub's Releases would serve them, byte ranges included. */
function serve(root: string, port: number) {
  const served: { readonly path: string; readonly at: number }[] = [];
  const server = createServer((request, response) => {
    const file = path.join(root, decodeURIComponent((request.url ?? "/").split("?")[0]!));
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) return void response.writeHead(404).end();
    served.push({ path: path.basename(file), at: Date.now() });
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
  return { served, close: () => server.close() };
}

for (const entry of await readdir(folder).catch(() => [])) if (entry !== "logs") await rm(path.join(folder, entry), { recursive: true, force: true });
await mkdir(path.dirname(log), { recursive: true });
const feedUrl = `http://127.0.0.1:${feedPort}/`;
const checkSigningKey = makeUpdateKeys().privateKey;
const olderBuild = await packageApp("mac-x64", { kind: "check", macSigning: "signed", version: older, feedUrl, output: path.join(folder, "older"), notes, signingKey: checkSigningKey });
const newerBuild = await packageApp("mac-x64", { kind: "check", macSigning: "signed", version: newer, feedUrl, output: path.join(folder, "newer"), notes, signingKey: checkSigningKey });
// Fuses set as hubnx Agent ships them: no program can run its code as hubnx Agent (P1).
const fuses = await fuseProblems(path.join(newerBuild, "mac", bundleName, "Contents", "MacOS", productNames.check));
if (fuses.length > 0) throw new Error(`FUSES_OPEN: ${fuses.join(", ")}`);
// Signed with V8's JIT alone: library validation stays on, so no other program's library loads into hubnx Agent (P1).
const entitlements = execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", path.join(newerBuild, "mac", bundleName)], { encoding: "utf8" });
if (entitlements.includes("disable-library-validation") || !entitlements.includes("allow-jit")) throw new Error(`ENTITLEMENTS_WRONG: ${entitlements.slice(0, 400)}`);

// Installed as a person does: the app copied out of its disk image.
const mount = path.join(folder, "disk-image");
await mkdir(path.dirname(installed), { recursive: true });
execFileSync("hdiutil", ["attach", path.join(olderBuild, `hubnx-agent-${older}-mac-x64.dmg`), "-nobrowse", "-readonly", "-mountpoint", mount]);
try {
  execFileSync("ditto", [path.join(mount, bundleName), installed]);
} finally {
  execFileSync("hdiutil", ["detach", mount]);
}
await mkdir(dataFolder, { recursive: true, mode: 0o700 });
await writeFile(path.join(dataFolder, "settings.json"), JSON.stringify({ route: "lmstudio", model: "scripted", monthlyCapUsd: 10, timeZone: "America/Los_Angeles", toolsFolder: path.join(folder, "tools"), conversation: 1 }));

const server = serve(newerBuild, feedPort);
const model = await standInModel();
await clearAppTraces();
const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
try {
  openInstalled();
  await waitFor("the older copy open", 60, () => openCopy() !== null);
  const olderCopy = openCopy();
  let page = await appWindow();
  const line = page.locator('[data-notice="update"]');
  await line.getByText(`hubnx Agent ${newer} is ready`).waitFor({ timeout: 300_000 });
  await report(`the line, after ${seconds()} s: ${(await line.innerText()).split("\n")[0]}`);
  // The watcher matches windows by the name of the app they belong to: macOS must list the check build's hidden window under the name
  // it watches, or "never on screen" would mean only that it looked for the wrong name.
  if (!(await windowOwners("all"))?.includes(productNames.check)) throw new Error(`WATCHER_BLIND: macOS lists no window owned by "${productNames.check}", the name the screen is watched by`);
  await report(`the watcher's name: macOS lists the check build's hidden window as owned by "${productNames.check}"`);
  await line.getByRole("button", { name: "What's new" }).click();
  if (!(await line.innerText()).includes(notes[0]!.lines[0]!)) throw new Error("WHATS_NEW_MISSING: the newer's line isn't under the update line");
  await page.screenshot({ path: path.join(folder, "line.png") });
  // A card waiting at Restart: it waits for the card, and restarts once it's answered (P10).
  const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
  await box.fill("Remind me to water the plants every hour");
  await box.press("Enter");
  const card = page.locator('.card[data-waiting="true"]');
  await card.waitFor({ timeout: 60_000 });
  await line.getByRole("button", { name: "Restart when done" }).click();
  await line.getByText("hubnx Agent restarts as soon as it finishes what it's doing.").waitFor({ timeout: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  if (openCopy() !== olderCopy) throw new Error("RESTARTED_OVER_A_CARD: the update restarted while a card waited");
  await report("Restart when done: held while a card waited");
  await card.getByRole("button", { name: /^Don't/ }).click();
  await waitFor("the older copy to quit", 60, () => openCopy() !== olderCopy);
  await waitFor(`version ${newer} in place`, 180, () => installedVersion() === newer);
  await waitFor("the newer copy open", 60, () => ![null, olderCopy].includes(openCopy()));
  if (statSync(installed).uid !== process.getuid?.()) throw new Error("UPDATE_INSTALLED_AS_ROOT: Squirrel needed an administrator's password");
  execFileSync("codesign", ["--verify", "--deep", "--strict", installed]);
  execFileSync("spctl", ["--assess", "--type", "execute", installed]);
  // Started on this data: it took over the restart record (cleared at its start), never left for a later open.
  await waitFor("the newer copy to take over the restart", 90, async () => (JSON.parse(await readFile(path.join(dataFolder, "app", "updates.json"), "utf8").catch(() => "{}")) as { restart?: unknown }).restart == null);
  await report(`updated ${older} → ${newer} in ${seconds()} s: open on this data, still this user's, signed, accepted by macOS`);

  // Opened again with its DevTools (Squirrel opened it without): What's new, its hint, then Go back.
  execFileSync("pkill", ["-f", program]);
  await waitFor("the newer copy to close", 30, () => openCopy() === null);
  openInstalled();
  page = await appWindow();
  const whatsNew = page.locator('[data-notice="whats-new"]');
  await whatsNew.waitFor({ timeout: 60_000 });
  const said = await whatsNew.innerText();
  if (!said.includes(`What's new in hubnx Agent ${newer}`) || !said.includes(`You can go back to ${older}`)) throw new Error(`WHATS_NEW_WRONG: ${said}`);
  await report(`What's new on the newer's first open: ${said.replace(/\n+/g, " · ")}`);
  await page.locator("#open-settings").click();
  const settings = page.locator("dialog#settings");
  await settings.getByRole("button", { name: `Go back to ${older}` }).click();
  const question = await settings.locator(".settings-confirm").innerText();
  await report(`Go back's question: ${question.replace(/\n+/g, " · ")}`);
  await page.screenshot({ path: path.join(folder, "go-back.png") });
  const newerCopy = openCopy();
  const wentBackAt = Date.now();
  await settings.locator(".settings-confirm").getByRole("button", { name: "Go back" }).click();
  await waitFor("the newer copy to quit", 60, () => openCopy() !== newerCopy);
  await waitFor(`version ${older} in place again`, 120, () => installedVersion() === older);
  await waitFor("the older copy open again", 60, () => ![null, newerCopy].includes(openCopy()));
  execFileSync("codesign", ["--verify", "--deep", "--strict", installed]);
  const record = JSON.parse(await readFile(path.join(dataFolder, "app", "updates.json"), "utf8")) as { skipped?: string };
  if (record.skipped !== newer) throw new Error(`GO_BACK_UNRECORDED: ${JSON.stringify(record)}`);
  // It checks the feed again at start, but never downloads the version it went back from.
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  const downloadedAgain = server.served.filter((each) => each.at > wentBackAt && each.path.endsWith(".zip"));
  if (downloadedAgain.length > 0) throw new Error(`DOWNLOADED_AGAIN: ${downloadedAgain.map((each) => each.path).join(", ")}`);
  await report(`went back ${newer} → ${older}: in place, signed, ${newer} recorded as skipped and not downloaded again`);
} catch (error) {
  const output = existsSync(appOutput) ? readFileSync(appOutput, "utf8").trim() : "";
  await report(`FAILED: ${String(error)}\n--- the app's output:\n${output || "(none)"}`);
  process.exitCode = 1;
} finally {
  await report(`served: ${[...new Set(server.served.map((each) => each.path))].join(", ") || "nothing"}`);
  try {
    execFileSync("pkill", ["-f", program]);
  } catch {
    // none open
  }
  server.close();
  model.close();
  const { seen: tookTheScreen, reads } = watcher.stop();
  await report(`the screen: read ${reads.front} times for the frontmost app and ${reads.windows} times for windows on screen; ${tookTheScreen.length === 0 ? `${productNames.check} never in front and never on screen` : tookTheScreen.join("; ")}`);
  // A watcher that couldn't read would have seen nothing: that proves nothing.
  if (reads.front === 0 || reads.windows === 0) {
    await report("FAILED: the screen couldn't be watched (lsappinfo or the window list never answered)");
    process.exitCode = 1;
  }
  await waitFor("the app to close", 30, () => openCopy() === null).catch((error: unknown) => report(String(error)));
  await clearAppTraces();
  if (tookTheScreen.length > 0) {
    await report(`FAILED: the check took the screen: ${tookTheScreen.join("; ")} (the frontmost app was ${watcher.before ?? "unknown"})`);
    process.exitCode = 1;
  }
}
// The window's DevTools connections would keep this process open.
process.exit(process.exitCode ?? 0);
