// Commands on Windows, in Microsoft's own sandbox: MXC's ProcessContainer through `@microsoft/mxc-sdk`, pinned to
// exactly 1.1.0 (it removed the old fallbacks, which needed an administrator), behind this module only
// (docs/decisions/v1-step7.md). `sandbox.ts` hands Windows here; nothing else knows MXC.
//
// Its rule, as on Mac and Linux: the files folder read and written, hubnx Agent's data folder and the person's own
// folders denied, no network (DNS included), a time limit that ends the command's whole tree (MXC puts it in a job),
// a clean environment. MXC opens only what it's given, so the folders of programs on the person's PATH are given
// read-only, under a rule that keeps it to programs' folders (`programFolders`).
//
// What it can't stop (step 8's "What the sandbox doesn't stop"): a command can read the person's saved environment
// variables (mxc#1670), see file names across the drive outside the denied folders (Node needs the drive root
// listed), and run a program it finds in the files folder (inside the sandbox all the same).

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, open, realpath, rm, stat } from "node:fs/promises";
import { homedir, release, version } from "node:os";
import { win32 } from "node:path";
import { Readable, Writable } from "node:stream";
import { EventEmitter } from "node:events";
import type * as Mxc from "@microsoft/mxc-sdk/v1";
import type { Folders } from "./folders.ts";

// Windows' own path rules wherever this runs (case ignored, `\\` and drive letters), so its rules can be tested on any
// computer; it only ever sandboxes on Windows.
const { dirname, join, parse, sep, relative, isAbsolute } = win32;

/** True when `path` is `folder` or anything inside it, by Windows' rules. */
export function within(path: string, folder: string): boolean {
  const between = relative(folder, path);
  return between === "" || (between !== ".." && !between.startsWith(`..${sep}`) && !isAbsolute(between));
}

/** What a command run in the sandbox gives back; the same shape on every system (sandbox.ts). */
export type WindowsCommandResult = {
  readonly exitCode: number | null;
  readonly output: string;
  readonly ended: "finished" | "timed_out" | "stopped";
};

/** Windows 11 24H2 is build 26100; MXC's ProcessContainer needs it or later, with the update that brings it. */
const firstBuildWithMxc = 26_100;
const keptOutputBytes = 200_000;

/** The person's own folders, denied by name as well as by MXC's default, so a command can't even list what's in them. */
const personalFolders = ["Documents", "Desktop", "Downloads", "Pictures", "Videos", "Music", "OneDrive"];
/** Folders synced to a cloud: never given to commands, even when one holds programs on the PATH. */
const cloudSynced = /\\(OneDrive|Dropbox|Google Drive|My Drive|iCloudDrive|Box)(\\| -|$)/i;
/** Files that make a folder one of programs'. */
const programFile = /\.(exe|cmd|bat|com)$/i;

/** hubnx Agent's words for where commands can't run (v1-step7.md › Decided 2), as `sandbox.ts`'s reasons. */
export const windowsRefusals = {
  tooOld: "commands need Windows 11 version 24H2 or later, whose own sandbox keeps them safe; everything else works",
  updateMissing: "commands need a newer Windows update: open Settings › Windows Update, install what it offers, then restart hubnx Agent",
  server: "commands don't run on Windows Server; everything else works",
  restartWindows: "Windows needs a restart before hubnx Agent can run more commands (a Windows limit after many commands); everything else keeps working. Restart Windows when it suits you.",
} as const;

/** Why commands can't run on this Windows by its build and edition alone, or null to ask MXC itself. */
export function windowsTooOldWhy(given: { readonly release: string; readonly version: string }): string | null {
  if (/server/i.test(given.version)) return windowsRefusals.server;
  const build = Number(given.release.split(".")[2]);
  return Number.isFinite(build) && build < firstBuildWithMxc ? windowsRefusals.tooOld : null;
}

/**
 * The PATH's folders that hold programs, given to commands read-only (v1-step7.md › Decided 7): never the home
 * folder or one above it, one above or inside a denied folder, a cloud-synced folder, or one that doesn't exist or
 * holds no program.
 */
export function programFolders(given: { readonly path: string; readonly home: string; readonly systemRoot: string; readonly denied: readonly string[]; readonly holdsPrograms: (folder: string) => boolean }): string[] {
  const kept: string[] = [];
  for (const entry of given.path.split(";")) {
    const folder = entry.trim().replace(/^"|"$/g, "").replace(/[\\/]+$/, "");
    if (folder === "" || !/^[a-z]:\\/i.test(folder) || kept.some((each) => each.toLowerCase() === folder.toLowerCase())) continue;
    // Windows' own folders every app may read already; the rest by the rule.
    if (within(folder, given.systemRoot)) continue;
    if (within(given.home, folder) || given.denied.some((denied) => within(denied, folder) || within(folder, denied)) || cloudSynced.test(`${folder}\\`)) continue;
    if (given.holdsPrograms(folder)) kept.push(folder);
  }
  return kept;
}

function holdsPrograms(folder: string): boolean {
  try {
    return statSync(folder).isDirectory() && readdirSync(folder).some((name) => programFile.test(name));
  } catch {
    return false;
  }
}

/**
 * A path under %APPDATA% as the real folder in each of hubnx Agent's Store packages: an MSIX's writes there are redirected
 * into its package's LocalCache, and a command, outside the package, sees the real one (docs/decisions/v1-step7.md).
 */
export function storeCopies(paths: readonly string[], given: { readonly appData: string; readonly localAppData: string; readonly packages: readonly string[] }): string[] {
  return paths.filter((path) => within(path, given.appData)).flatMap((path) => given.packages.map((family) => join(given.localAppData, "Packages", family, "LocalCache", "Roaming", relative(given.appData, path))));
}

/** `storeCopies` for this computer: hubnx Agent's packages as Windows installed them (none outside the Store's copy). */
export function storeCopiesOf(paths: readonly string[]): string[] {
  const appData = process.env["APPDATA"];
  const localAppData = process.env["LOCALAPPDATA"];
  if (!appData || !localAppData) return [];
  const packages = (() => {
    try {
      return readdirSync(join(localAppData, "Packages")).filter((name) => /surehand/i.test(name));
    } catch {
      return [];
    }
  })();
  return storeCopies(paths, { appData, localAppData, packages });
}

/** Where the sandbox is set up: the folders and what's given for this computer. */
type Ready = {
  readonly folders: Folders;
  readonly programs: readonly string[];
  readonly denied: readonly string[];
};
let ready: Ready | null = null;
let sdk: typeof Mxc | null = null;

/**
 * The SDK, loaded only on Windows. In the packaged app its DLL is read from the unpacked copy beside the archive
 * (Windows can't load a DLL from inside app.asar), and Windows' own folders come first on the PATH: the SDK runs
 * `whoami` by bare name, which found Git's under a PATH with Git's tools first (step 7's gate).
 */
async function loadSdk(root: string | null): Promise<typeof Mxc> {
  if (sdk) return sdk;
  const library = root ? unpackedLibraryFolder(root, process.arch) : null;
  if (library && existsSync(join(library, "mxc_ffi.dll"))) process.env["MXC_FFI_DIR"] = library;
  const system = process.env["SystemRoot"] ?? "C:\\Windows";
  const rest = (process.env["PATH"] ?? "").split(";").filter((entry) => entry !== "" && !entry.toLowerCase().startsWith(system.toLowerCase()));
  process.env["PATH"] = [join(system, "System32"), system, join(system, "System32", "Wbem"), ...rest].join(";");
  sdk = await import("@microsoft/mxc-sdk/v1");
  return sdk;
}

/** The SDK's native library folder for this chip, beside the archive when packaged (`asarUnpack`). */
export function unpackedLibraryFolder(packageRoot: string, architecture: string): string | null {
  const archive = `${sep}app.asar${sep}`;
  if (!packageRoot.includes(archive)) return null;
  return join(packageRoot.replace(archive, `${sep}app.asar.unpacked${sep}`), "bin", architecture === "arm64" ? "arm64" : "x64");
}

/**
 * Sets the sandbox up for these folders, or says why commands can't run here: the build and edition first, then
 * MXC's own answer (no container made), then one harmless command, as on Linux.
 */
export async function startWindowsSandbox(folders: Folders, sdkRoot: string | null): Promise<{ readonly ready: true; readonly programs: readonly string[] } | { readonly ready: false; readonly reason: string }> {
  const tooOld = windowsTooOldWhy({ release: release(), version: version() });
  if (tooOld) return { ready: false, reason: tooOld };
  let mxc: typeof Mxc;
  try {
    mxc = await loadSdk(sdkRoot);
  } catch (error) {
    return { ready: false, reason: `the sandbox couldn't load (${error instanceof Error ? error.message : String(error)})` };
  }
  const backend = (() => {
    try {
      return mxc.getAvailableBackends().find((each) => each.backend === "processcontainer") ?? null;
    } catch {
      return null;
    }
  })();
  if (!backend || backend.tier !== "base-container") return { ready: false, reason: windowsRefusals.updateMissing };
  const home = homedir();
  // Never one holding the files folder: the person may have put it in Documents.
  const personal = [folders.data, ...personalFolders.map((name) => join(home, name)).filter((folder) => existsSync(folder) && !within(folders.tools, folder))];
  // Only folders that exist: a denied path whose parent is missing can make MXC refuse the launch (step 7's review, S8).
  const denied = [...personal, ...storeCopiesOf(personal).filter((folder) => existsSync(folder))];
  const programs = programFolders({ path: process.env["PATH"] ?? "", home, systemRoot: process.env["SystemRoot"] ?? "C:\\Windows", denied, holdsPrograms });
  ready = { folders, programs, denied };
  const tried = await runInWindowsSandbox("echo sandboxed-ok", { timeoutMs: 30_000, signal: new AbortController().signal });
  if (tried.exitCode !== 0 || !tried.output.includes("sandboxed-ok")) {
    ready = null;
    // Windows' resource limit, already in its own words from the launch (step 7's review, K5).
    if (tried.output.includes(windowsRefusals.restartWindows)) return { ready: false, reason: windowsRefusals.restartWindows };
    const said = tried.output.trim().split(/\r?\n/).pop()?.slice(0, 200) || `it ended with ${tried.exitCode}`;
    return { ready: false, reason: `the sandbox couldn't run a command on this computer (${said})` };
  }
  return { ready: true, programs };
}

export function stopWindowsSandbox(): void {
  ready = null;
}

/** Where a command may read and write, and what it's given (sandbox.ts › SandboxedPlace). */
export type WindowsPlace = {
  readonly readable?: readonly string[];
  readonly writable?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
};

/**
 * MXC's request for one command: `cmd.exe` (PowerShell can't load its own commands in the container: the gate),
 * the folders, no network, the UI on (Node won't start without it: mxc#1629), the drive root listed (Node and `del`
 * fail without it: mxc#1461), and an environment hubnx Agent builds, with nothing of the person's.
 */
export function commandRequest(given: { readonly command: string; readonly folders: Folders; readonly programs: readonly string[]; readonly denied: readonly string[]; readonly place: WindowsPlace; readonly timeoutMs: number | null; readonly systemRoot: string; readonly localAppData: string }): Mxc.ContainerRequest {
  const { tools } = given.folders;
  const writable = given.place.writable ?? [tools];
  const readable = (given.place.readable ?? [tools]).filter((folder) => !writable.includes(folder));
  const scratch = join(writable[0]!, ".tmp");
  return {
    command: `cmd.exe /d /s /c "${given.command}"`,
    filesystem: { readwritePaths: [...writable], readonlyPaths: [...readable, ...given.programs], deniedPaths: [...given.denied] },
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    ui: { disable: false, clipboard: "none" },
    // The files folder's drive root and Windows' own: Node fails to start a script without both listed (mxc#1461;
    // step 7's review, S9, for a files folder on another drive).
    containment: { type: "processcontainer", config: { filesystem: { enumeratePaths: [...new Set([parse(tools).root.toUpperCase(), parse(given.systemRoot).root.toUpperCase()])] } } },
    ...(given.timeoutMs === null ? {} : { timeoutMs: given.timeoutMs }),
    workingDirectory: given.place.cwd ?? writable[0]!,
    environment: {
      ...given.place.env,
      SystemRoot: given.systemRoot,
      windir: given.systemRoot,
      SystemDrive: given.systemRoot.slice(0, 2),
      ComSpec: join(given.systemRoot, "System32", "cmd.exe"),
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      PATH: [join(given.systemRoot, "System32"), given.systemRoot, join(given.systemRoot, "System32", "Wbem"), ...given.programs].join(";"),
      // MXC refuses a launch without it; a command can't read it unless given.
      LOCALAPPDATA: given.localAppData,
      USERPROFILE: writable[0]!,
      HOME: writable[0]!,
      TEMP: scratch,
      TMP: scratch,
    },
    inheritDefaultEnvironment: false,
  };
}

function requestFor(command: string, place: WindowsPlace, timeoutMs: number | null): Mxc.ContainerRequest {
  if (!ready) throw new Error("The sandbox isn't running");
  const { tools, data } = ready.folders;
  const writable = place.writable ?? [tools];
  if (writable.length === 0 || writable.some((folder) => !within(folder, tools))) throw new Error("A sandboxed command may only write inside hubnx Agent's tools folder");
  const skills = (place.readable ?? []).filter((folder) => within(folder, data));
  if (skills.some((folder) => !within(folder, join(data, "skills")))) throw new Error("A sandboxed command may read only installed skills in hubnx Agent's data");
  return commandRequest({ command, folders: ready.folders, programs: ready.programs, denied: skills.length === 0 ? ready.denied : deniedAround(data, skills, ready.denied), place, timeoutMs, systemRoot: process.env["SystemRoot"] ?? "C:\\Windows", localAppData: process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local") });
}

/**
 * A skill reads its own folder inside hubnx Agent's data: then the data folder's other entries are denied one by one,
 * and the other skills, instead of the whole folder, whose deny would cover the skill's own.
 */
export function deniedAround(data: string, skills: readonly string[], denied: readonly string[], list: (folder: string) => readonly string[] = (folder) => readdirSync(folder)): string[] {
  const skillsFolder = join(data, "skills");
  const others = (folder: string, keep: (path: string) => boolean) => list(folder).map((name) => join(folder, name)).filter(keep);
  return [
    ...denied.filter((folder) => folder !== data),
    ...others(data, (path) => path !== skillsFolder),
    ...others(skillsFolder, (path) => !skills.some((skill) => within(skill, path))),
  ];
}

/** Runs one command: its output (the end kept when long), how it ended; everything it started ends with it. */
export async function runInWindowsSandbox(command: string, options: WindowsPlace & { readonly timeoutMs: number; readonly signal: AbortSignal }): Promise<WindowsCommandResult> {
  const request = requestFor(command, options, options.timeoutMs);
  await mkdir(String(request.environment?.["TEMP"]), { recursive: true });
  let child: Mxc.MxcProcess;
  try {
    child = await sdk!.spawn(request);
  } catch (error) {
    return { exitCode: null, output: launchFailure(error), ended: "finished" };
  }
  let output = Buffer.alloc(0);
  const keep = (chunk: Buffer | string) => {
    output = Buffer.concat([output, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
    if (output.byteLength > keptOutputBytes * 2) output = output.subarray(output.byteLength - keptOutputBytes);
  };
  child.standardOutput?.on("data", keep);
  child.standardError?.on("data", keep);
  let stopped = false;
  const onAbort = () => {
    stopped = true;
    child.kill();
  };
  options.signal.addEventListener("abort", onAbort, { once: true });
  if (options.signal.aborted) onAbort();
  try {
    const result = await child.wait();
    const text = output.byteLength > keptOutputBytes ? `[…the start is cut]\n${output.subarray(output.byteLength - keptOutputBytes).toString("utf8")}` : output.toString("utf8");
    return { exitCode: stopped || result.timedOut ? null : result.exitCode, output: text, ended: stopped ? "stopped" : result.timedOut ? "timed_out" : "finished" };
  } finally {
    options.signal.removeEventListener("abort", onAbort);
    child.dispose();
  }
}

/**
 * A launch MXC refused, in words: Windows' resource limit (its kernel leak) asks for a restart; anything else says
 * MXC's own reason, and is logged where it can be searched (step 7's review, K5).
 */
export function launchFailure(error: unknown): string {
  const code = (error as { code?: string; nativeCode?: string } | null) ?? {};
  const text = error instanceof Error ? `${error.message} ${code.nativeCode ?? ""}` : String(error);
  console.error(`surehand_sandbox_launch_failed: ${code.code ?? "unknown"} ${text.trim().slice(0, 500)}`);
  if (/0x800705AA|insufficient system resources/i.test(text)) return windowsRefusals.restartWindows;
  return `The command couldn't be started: ${(error instanceof Error ? error.message : String(error)).trim().split(/\r?\n/)[0]!.slice(0, 200)}`;
}

/** A long-running process (a tool server), talking over its standard input and output; `stop` ends its whole tree. */
export async function startInWindowsSandbox(command: string, place: WindowsPlace): Promise<WindowsProcess> {
  const request = requestFor(command, place, null);
  try {
    return new WindowsProcess(await sdk!.spawn(request));
  } catch (error) {
    // Windows' resource limit says a restart is needed, here as for commands (step 7's review, S2).
    if (launchFailure(error) === windowsRefusals.restartWindows) throw new Error(windowsRefusals.restartWindows);
    throw error;
  }
}

/** MXC's process as the sandboxed process every system gives (sandbox.ts › SandboxedProcess). */
export class WindowsProcess extends EventEmitter {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly #child: Mxc.MxcProcess;
  constructor(child: Mxc.MxcProcess) {
    super();
    this.#child = child;
    this.stdin = (child.standardInput as Writable | null) ?? new Writable({ write: (_chunk, _encoding, done) => done() });
    this.stdout = (child.standardOutput as Readable | null) ?? Readable.from([]);
    this.stderr = (child.standardError as Readable | null) ?? Readable.from([]);
    child.wait().then(
      (result) => this.emit("exit", result.exitCode),
      () => this.emit("exit", null),
    );
  }
  stop(): void {
    try {
      this.#child.kill();
    } catch {
      // Already gone.
    }
  }
}

// The file tools on Windows (docs/decisions/v1-step7.md): `cmd.exe` has no way to write a file byte for byte, so
// reads and lists happen here, each checked to be the file at a link-free path inside the files folder after it's
// opened (a folder swapped for a junction meanwhile is refused); a write's final move, and a removal, happen inside
// the sandbox, where the system refuses anything outside the files folder. Paths reach `cmd` through the
// environment, so no name is ever read as part of the command.

function readyFolders(): Folders {
  if (!ready) throw new Error("The sandbox isn't running");
  return ready.folders;
}

/** The real path of `path`, refused unless it's inside the files folder. */
async function inFiles(path: string): Promise<string> {
  const { tools, data } = readyFolders();
  const real = await realpath(path).catch(() => {
    throw new Error("there's no such file");
  });
  if (!within(real, tools) || within(real, data)) throw new Error(refusedWords);
  return real;
}

const refusedWords = "the system refused it: it's outside hubnx Agent's folder, or a file only the person may change";
const noFileIds = "hubnx Agent's folder is on a drive where Windows can't tell files apart (exFAT, FAT or a network share), so its files can't be read safely: move the folder to this computer's main drive";

/** A file's bytes, refused past `limitBytes`, and only if the file opened is the one inside the files folder. */
export async function readInWindowsSandbox(path: string, limitBytes: number): Promise<Buffer> {
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === "ENOENT" ? "there's no such file" : refusedWords);
  });
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile()) throw new Error("Operation not permitted, or not a plain file");
    const there = await stat(await inFiles(path), { bigint: true });
    // A drive that gives no file ids (exFAT, FAT, some network shares) can't prove the file opened is the one checked:
    // refused, never read on trust (step 7's review, S4).
    if (opened.ino === 0n || there.ino === 0n) throw new Error(noFileIds);
    if (there.ino !== opened.ino || there.dev !== opened.dev) throw new Error(refusedWords);
    if (opened.size > BigInt(limitBytes)) throw new Error("the file is larger than can be read whole");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/**
 * The entries in a folder, listed inside the sandbox: a folder swapped for a junction to hubnx Agent's data is refused by
 * the system, never by a check a race could slip between (step 7's review, S3). Each line is the entry's attributes,
 * size and name, in UTF-8.
 */
export async function listInWindowsSandbox(folder: string): Promise<{ readonly name: string; readonly kind: "file" | "folder" | "other"; readonly size: number }[]> {
  const listed = await runInWindowsSandbox(`chcp 65001 >nul & cd /d "%SH_FOLDER%" && for /f "delims=" %F in ('dir /a /b 2^>nul') do @echo %~aF^|%~zF^|%F`, { timeoutMs: 30_000, signal: new AbortController().signal, env: { SH_FOLDER: folder } });
  if (listed.ended !== "finished" || /access is denied|cannot find the path|the system cannot find/i.test(listed.output)) throw new Error(refusal(listed.output));
  return parseListing(listed.output);
}

/** `listInWindowsSandbox`'s lines as entries: `%~a` gives "d" first for a folder and "l" for a link (a junction). */
export function parseListing(output: string): { readonly name: string; readonly kind: "file" | "folder" | "other"; readonly size: number }[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^([-a-z]{9,})\|(\d*)\|(.+)$/i.exec(line.trimEnd());
    if (!match) return [];
    const [, attributes = "", size = "", name = ""] = match;
    const kind = attributes.includes("l") ? "other" : attributes.startsWith("d") ? "folder" : "file";
    return [{ name, kind, size: kind === "file" ? Number(size) || 0 : 0 } as const];
  });
}

/**
 * Writes a file whole: the text to a new file under a random name at the files folder's root (the files folder itself
 * can't be swapped: that would need its parent, the home folder), then moved into place inside the sandbox, where the
 * system refuses any destination outside the files folder. A command can only touch the temporary file as it can any
 * file in the files folder; it's removed whenever the move doesn't happen (step 7's review, S6).
 */
export async function writeInWindowsSandbox(path: string, text: string): Promise<void> {
  const { tools } = readyFolders();
  const temporary = join(tools, `.sh-${randomUUID().slice(0, 8)}.tmp`);
  try {
    const file = await open(temporary, "wx");
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    const moved = await runInWindowsSandbox('(if not exist "%SH_FOLDER%" mkdir "%SH_FOLDER%") && move /y "%SH_FROM%" "%SH_TO%" >nul', { timeoutMs: 30_000, signal: new AbortController().signal, env: { SH_FOLDER: dirname(path), SH_FROM: temporary, SH_TO: path } });
    if (moved.ended !== "finished" || moved.exitCode !== 0) throw new Error(refusal(moved.output));
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Removes a file inside the sandbox; a folder is refused, a link removed as a link. */
export async function removeInWindowsSandbox(path: string): Promise<void> {
  const removed = await runInWindowsSandbox('if exist "%SH_PATH%\\*" (echo Not a plain file 1>&2 & exit /b 1) else (del /f /q "%SH_PATH%")', { timeoutMs: 30_000, signal: new AbortController().signal, env: { SH_PATH: path } });
  // `del` exits 0 when it finds nothing, and a file the sandbox hides is nothing to it: said, never a quiet success.
  if (removed.ended !== "finished" || removed.exitCode !== 0 || /access is denied|could not find/i.test(removed.output)) throw new Error(refusal(removed.output));
}

/** A refused file operation in plain words, never Windows' message with its paths; Windows' resource limit as itself (S2). */
export function refusal(said: string): string {
  if (said.includes(windowsRefusals.restartWindows)) return windowsRefusals.restartWindows;
  return /access is denied|not a plain file/i.test(said) ? refusedWords : /cannot find|could not find/i.test(said) ? "there's no such file" : "the file couldn't be changed";
}
