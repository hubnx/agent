// The one sandbox commands run in: the operating system's own (Seatbelt on macOS, bubblewrap on Linux), through
// `@anthropic-ai/sandbox-runtime` behind this module only, pinned to an exact version (docs/port/tools.md › 3);
// Windows' (MXC) in `windows-sandbox.ts`, which this module hands Windows to (docs/decisions/v1-step7.md).
// No Docker. There's no way for a command to run outside it: when it can't start, commands are refused.
//
// Its rule: reads denied across every person's home folder, hubnx Agent's data folder, the system's shared
// temporary folders, logs and keychains, then allowed back for the tools folder (and, for a skill, its own
// folder); writes allowed only in the tools folder, and never to files something trusted runs later (`.git`,
// editor and shell settings); nothing in the tools folder may be run directly; no network. A deny wins.
//
// What it can't stop (docs/port/tools.md › Built › 7b's review): a command can read what's kept with the system's
// service manager (`launchctl`), and a process that leaves its group within a moment of starting can outlive the
// command. With the file tools inside the sandbox too, neither reaches hubnx Agent's data.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { within, type Folders } from "./folders.ts";
import { listInWindowsSandbox, readInWindowsSandbox, removeInWindowsSandbox, runInWindowsSandbox, startInWindowsSandbox, startWindowsSandbox, stopWindowsSandbox, writeInWindowsSandbox } from "./windows-sandbox.ts";

const onWindows = platform() === "win32";

export type Sandbox =
  /** `readOnly`: folders commands may read, not change, beyond hubnx Agent's (Windows: programs' folders on the PATH). */
  | { readonly kind: "ready"; readonly folders: Folders; readonly readOnly: readonly string[] }
  | { readonly kind: "unavailable"; readonly reason: string };

export type CommandResult = {
  readonly exitCode: number | null;
  /** The command's output and errors, as they came, cut to the last part when long. */
  readonly output: string;
  readonly ended: "finished" | "timed_out" | "stopped";
  /**
   * Processes it had started that were still running when it ended, and were stopped; null where the system ends
   * them all without saying how many (Windows' job object).
   */
  readonly leftRunning: number | null;
};

/** A long-running process in the sandbox (a tool server), the same on every system. */
export type SandboxedProcess = {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Ends it and everything it started. */
  stop(): void;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

const keptOutputBytes = 200_000;
const watchEveryMs = 250;

/** Folders no command reads, whatever it's given: home folders, shared temporary folders, logs, keychains, other disks. */
function neverRead(folders: Folders): string[] {
  const shared =
    platform() === "darwin"
      ? ["/Users", "/private/var/folders", "/private/tmp", "/private/var/tmp", "/private/var/log", "/private/var/db", "/private/var/root", "/Volumes", "/Library/Logs", "/Library/Keychains", "/Library/Preferences", "/Library/Application Support", "/usr/local/etc"]
      : ["/home", "/root", "/tmp", "/var/tmp", "/var/log", "/media", "/mnt"];
  return [...shared, homedir(), folders.data];
}

/**
 * Never written, even in the tools folder: hubnx Agent's data; the library's shared `/tmp/claude` (its own default,
 * shared with every program using it); and files that something outside the sandbox runs on its own when it opens
 * the folder (a planted `.git` setting ran outside on a plain `git status`: CVE-2026-26268's pattern).
 */
function neverWrite(folders: Folders): string[] {
  const trusted = [".git", ".vscode", ".idea", ".github", ".claude", ".mcp.json", ".envrc", ".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".zshenv", ".profile", ".gitconfig", ".gitmodules"];
  return [folders.data, "/tmp/claude", "/private/tmp/claude", ...trusted.flatMap((name) => [`${folders.tools}/**/${name}`, `${folders.tools}/**/${name}/**`])];
}

/** Names the file tools never write either, for when they run without the sandbox: compared lowercased (the disk ignores case). */
export const trustedNames: ReadonlySet<string> = new Set([".git", ".vscode", ".idea", ".github", ".claude", ".mcp.json", ".envrc", ".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".zshenv", ".profile", ".gitconfig", ".gitmodules"]);

export function isTrustedName(name: string): boolean {
  return trustedNames.has(name.normalize("NFC").toLowerCase());
}

/**
 * Apple's developer tools (`git`, `python3`): `/usr/bin` holds launchers that look themselves up (in
 * `/private/var/db`, and a cache in a temporary folder commands can't write), so every run started with errors (the
 * second tools review). The tools' own programs come first on the search path, so the launchers aren't used.
 */
const developerFolder = ["/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"].find((folder) => existsSync(folder));

let started: Folders | null = null;

/** Starts the sandbox for these folders, or says in plain words why it can't run on this computer. */
export async function startSandbox(folders: Folders): Promise<Sandbox> {
  if (onWindows) {
    if (started && (started.data !== folders.data || started.tools !== folders.tools)) return { kind: "unavailable", reason: "the sandbox is already running for other folders in this process" };
    const windows = await startWindowsSandbox(folders, packageRoot("@microsoft/mxc-sdk"));
    if (!windows.ready) return { kind: "unavailable", reason: windows.reason };
    started = folders;
    return { kind: "ready", folders, readOnly: windows.programs };
  }
  const unsupported = unsupportedWhy(platform(), SandboxManager.isSupportedPlatform());
  if (unsupported) return { kind: "unavailable", reason: unsupported };
  const missing = SandboxManager.checkDependencies();
  // On Linux the sandbox's three programs are what an AppImage can't bring: said with how to get them (step 6).
  if (missing.errors.length > 0 && process.platform === "linux") return { kind: "unavailable", reason: `the sandbox needs bubblewrap, socat and ripgrep, which this computer lacks (${missing.errors.join("; ")}). Install them with "sudo apt install bubblewrap socat ripgrep", or install hubnx Agent's .deb, which brings them` };
  if (missing.errors.length > 0) return { kind: "unavailable", reason: `the sandbox needs something this computer lacks: ${missing.errors.join("; ")}` };
  if (started && (started.data !== folders.data || started.tools !== folders.tools)) return { kind: "unavailable", reason: "the sandbox is already running for other folders in this process" };
  if (!started) {
    const helpers = unpackedHelpers(packageRoot(sandboxRuntime));
    // The helpers' own folders stay readable inside the sandbox: an AppImage's sit under /tmp, which it hides (P2).
    const helperFolders = [...(helpers.seccomp ? [dirname(helpers.seccomp.applyPath)] : []), ...(helpers.javaAgentJarPath ? [dirname(helpers.javaAgentJarPath)] : [])];
    try {
      await SandboxManager.initialize({
        network: { allowedDomains: [], deniedDomains: [] },
        filesystem: { denyRead: neverRead(folders), allowRead: [folders.tools, ...helperFolders], allowWrite: [folders.tools], denyWrite: neverWrite(folders) },
        ...helpers,
      });
    } catch (error) {
      return { kind: "unavailable", reason: `the sandbox couldn't start (${error instanceof Error ? error.message : String(error)})` };
    }
    for (const warning of SandboxManager.checkDependencies().warnings) console.error(`surehand_sandbox_warning: ${warning}`);
    // One harmless command first: a sandbox that starts but can't run anything is said, never reported ready (P2, P15).
    const tried = await selfTest();
    if (tried !== null) {
      await SandboxManager.reset().catch(() => undefined);
      return { kind: "unavailable", reason: tried };
    }
    started = folders;
  }
  return { kind: "ready", folders, readOnly: [] };
}

/**
 * Why commands can't run on this kind of computer, or null when they can: in hubnx Agent's own words, never the
 * library's (step 6's review, P14). Windows says its own (windows-sandbox.ts).
 */
export function unsupportedWhy(system: NodeJS.Platform, libraryCan: boolean): string | null {
  return libraryCan ? null : `this kind of computer has no sandbox hubnx Agent can use yet (macOS, Linux and Windows 11 do; this is ${system})`;
}

/**
 * Why a sandbox that started couldn't run its first command, in words with what to do (P2): an AppImage on an Ubuntu
 * that restricts user namespaces can't get the permission the .deb's AppArmor profile gives.
 */
export function selfTestFailedWhy(given: { readonly appImage: boolean; readonly namespacesRestricted: boolean; readonly said: string }): string {
  if (given.appImage && given.namespacesRestricted) return "this Ubuntu lets only installed apps use the sandbox: install hubnx Agent's .deb, which brings what it needs, and commands will run";
  return `the sandbox couldn't run a command on this computer (${given.said})`;
}

/** Runs `true` in the sandbox: null when it ran, else why it couldn't, in words with what to do. */
async function selfTest(): Promise<string | null> {
  try {
    const { argv } = (await SandboxManager.wrapWithSandboxArgv("true", "/bin/sh")) as { argv: string[] };
    const ran = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      execFile(argv[0]!, argv.slice(1), { timeout: 20_000 }, (error, _stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, stderr: String(stderr) }));
    });
    if (ran.code === 0) return null;
    const restricted = (await readFile("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").catch(() => "0")).trim() === "1";
    return selfTestFailedWhy({ appImage: Boolean(process.env["APPIMAGE"]), namespacesRestricted: restricted, said: ran.stderr.trim().split("\n").pop()?.slice(0, 200) || `it ended with ${ran.code}` });
  } catch (error) {
    return selfTestFailedWhy({ appImage: false, namespacesRestricted: false, said: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Where the sandbox runtime's package is, as this process loaded it (inside the app's archive when packaged). The
 * core's bundle and the tests are ES modules, with import.meta.resolve; the main process's bundle is CommonJS, where
 * vite leaves import.meta empty and require finds it (step 6's Linux proof: the self-test, which the main process
 * runs, named the helper inside the archive, "not found").
 */
function packageRoot(name: string): string | null {
  if (typeof import.meta.resolve === "function") return packageRootFrom((each) => fileURLToPath(import.meta.resolve(each)), name);
  return packageRootFrom(typeof require === "function" ? (each) => require.resolve(each) : null, name);
}

const sandboxRuntime = "@anthropic-ai/sandbox-runtime";

/** A package's folder from its entry file (`dist/index.js`, both packages'), found by this module system's own resolver. */
export function packageRootFrom(resolve: ((name: string) => string) | null, name: string = sandboxRuntime): string | null {
  try {
    return resolve ? dirname(dirname(resolve(name))) : null;
  } catch {
    return null;
  }
}

/**
 * In a packaged app the runtime is read from its archive (app.asar), but the programs it hands a shell run from the
 * unpacked copy beside it: a shell can't see into the archive, so every sandboxed command failed "not found" on
 * Linux (step 6's Linux check). Its seccomp helper and Java proxy agent are named there instead; nothing changes run
 * from the repo.
 */
export function unpackedHelpers(root: string | null, architecture: string = process.arch, exists: (path: string) => boolean = existsSync): { seccomp?: { applyPath: string }; javaAgentJarPath?: string } {
  const archive = `${sep}app.asar${sep}`;
  if (root === null || !root.includes(archive)) return {};
  const unpacked = root.replace(archive, `${sep}app.asar.unpacked${sep}`);
  const seccomp = join(unpacked, "vendor", "seccomp", architecture === "arm64" ? "arm64" : "x64", "apply-seccomp");
  const jar = join(unpacked, "vendor", "java-proxy-agent", "srt-proxy-agent.jar");
  return { ...(exists(seccomp) ? { seccomp: { applyPath: seccomp } } : {}), ...(exists(jar) ? { javaAgentJarPath: jar } : {}) };
}

/** Stops the sandbox's helpers (its network proxy); for closing hubnx Agent, and for tests. */
export async function stopSandbox(): Promise<void> {
  if (!started) return;
  started = null;
  if (onWindows) return stopWindowsSandbox();
  await SandboxManager.reset();
}

/** Where a sandboxed process may read and write, and what it's given: the tools folder unless narrowed. */
export type SandboxedPlace = {
  /**
   * What it may read and write instead of the whole tools folder: a skill's script reads its own folder and
   * writes its own work folder only (docs/port/tools.md › 6). Writing is only ever inside the tools folder.
   */
  readonly readable?: readonly string[];
  readonly writable?: readonly string[];
  /** Extra environment: names and plain values hubnx Agent chose, never the person's. */
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
};

/** Starts a process in the sandbox, in its own process group (so stopping it stops everything it started). */
async function spawnInSandbox(sandbox: Extract<Sandbox, { kind: "ready" }>, command: string, place: SandboxedPlace, stdin: "ignore" | "pipe", signal?: AbortSignal): Promise<ChildProcess> {
  const { tools, data } = sandbox.folders;
  const readable = place.readable ?? [tools];
  const writable = place.writable ?? [tools];
  if (writable.length === 0 || writable.some((folder) => !within(folder, tools))) throw new Error("A sandboxed command may only write inside hubnx Agent's tools folder");
  if (readable.some((folder) => within(folder, data) && !within(folder, join(data, "skills")))) throw new Error("A sandboxed command may read only installed skills in hubnx Agent's data");
  const scratch = join(writable[0]!, ".tmp");
  await mkdir(scratch, { recursive: true });
  const custom = place.readable !== undefined || place.writable !== undefined;
  const customConfig = custom ? { filesystem: { denyRead: neverRead(sandbox.folders), allowRead: [...readable], allowWrite: [...writable], denyWrite: neverWrite(sandbox.folders) } } : undefined;
  // The temporary folder set inside, after the library's own (a folder it may write but not read back).
  const inside = `export TMPDIR=${quoted(scratch)}; ${command}`;
  const { argv } = (await SandboxManager.wrapWithSandboxArgv(inside, "/bin/sh", customConfig, signal)) as { argv: string[] };
  // Nothing in the tools folder may be run directly (a copied system program, a downloaded one): scripts run through
  // `sh` or `python3`. A Seatbelt profile's later rule wins, so this goes last.
  const profileAt = argv.indexOf("-p") + 1;
  if (platform() === "darwin" && profileAt > 0) argv[profileAt] = `${argv[profileAt]}\n(deny process-exec (subpath "${tools}"))`;
  return spawn(argv[0]!, argv.slice(1), {
    cwd: place.cwd ?? writable[0]!,
    detached: true,
    env: { ...place.env, PATH: `${developerFolder ? `${developerFolder}/usr/bin:` : ""}/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin`, HOME: writable[0]!, TMPDIR: scratch, LANG: "en_US.UTF-8", TERM: "dumb", ...(developerFolder ? { DEVELOPER_DIR: developerFolder } : {}) },
    stdio: [stdin, "pipe", "pipe"],
  });
}

/**
 * Stops a sandboxed process and everything it started: asked first, then made to. A group that's gone is never
 * signaled: its number may since belong to another program's group (the second tools review).
 */
export function stopProcessGroup(child: ChildProcess): void {
  const group = -child.pid!;
  const exists = () => {
    try {
      process.kill(group, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!exists()) return;
  try {
    process.kill(group, "SIGTERM");
  } catch {
    return;
  }
  setTimeout(() => {
    if (exists()) {
      try {
        process.kill(group, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
  }, 2_000).unref();
}

/** A long-running process in the sandbox (an MCP server), talking over its standard input and output. */
export async function startSandboxed(sandbox: Extract<Sandbox, { kind: "ready" }>, command: string, place: SandboxedPlace): Promise<SandboxedProcess> {
  if (onWindows) return startInWindowsSandbox(command, place);
  const child = await spawnInSandbox(sandbox, command, place, "pipe");
  return Object.assign(child as ChildProcess & { stdin: Writable; stdout: Readable; stderr: Readable }, { stop: () => stopProcessGroup(child) });
}

/** Every process on the computer: its parent, its process group, and when it started (a number is reused; a start isn't). */
function processTree(): Promise<Map<number, { readonly parent: number; readonly group: number; readonly started: string }>> {
  return new Promise((resolve) =>
    execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], (error, stdout) => {
      const processes = new Map<number, { parent: number; group: number; started: string }>();
      if (!error) for (const line of stdout.split("\n")) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
        if (match) processes.set(Number(match[1]), { parent: Number(match[2]), group: Number(match[3]), started: match[4]! });
      }
      resolve(processes);
    }),
  );
}

/**
 * Runs one command in the sandbox, in the tools folder, with nothing of the person's environment (no keys, no
 * paths of theirs). Everything it starts is watched: when it ends, at its time limit, or when the turn is stopped,
 * all of it is stopped, and the result comes back without waiting for anything left holding its output.
 */
export async function runSandboxed(sandbox: Extract<Sandbox, { kind: "ready" }>, command: string, options: SandboxedPlace & { readonly timeoutMs: number; readonly signal: AbortSignal }): Promise<CommandResult> {
  if (onWindows) return { ...(await runInWindowsSandbox(command, options)), leftRunning: null };
  const child = await spawnInSandbox(sandbox, command, options, "ignore", options.signal);
  const root = child.pid!;
  // Every process seen descending from it, by number and start: one that leaves its group, or its parent, is
  // still known; one that has ended is forgotten, so a number handed to another program later is never touched.
  const descendants = new Map<number, string>();
  // Group numbers its processes have had or could lead, kept for the whole run: a process that moves to a group of
  // its own, starts a child and exits leaves that child in a group still known (the second tools review).
  const groups = new Set<number>([root]);
  const look = async () => {
    const processes = await processTree();
    for (const [pid, started] of descendants) if (processes.get(pid)?.started !== started) descendants.delete(pid);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [pid, { parent, group, started }] of processes) if (pid !== root && !descendants.has(pid) && (parent === root || descendants.has(parent) || groups.has(group))) {
        descendants.set(pid, started);
        groups.add(pid).add(group);
        grew = true;
      }
    }
  };
  const watching = setInterval(() => void look(), watchEveryMs);
  void look();
  return new Promise<CommandResult>((resolve) => {
    let output = Buffer.alloc(0);
    const keep = (chunk: Buffer) => {
      output = Buffer.concat([output, chunk]);
      if (output.byteLength > keptOutputBytes * 2) output = output.subarray(output.byteLength - keptOutputBytes);
    };
    child.stdout!.on("data", keep);
    child.stderr!.on("data", keep);
    let ended: CommandResult["ended"] = "finished";
    let done = false;
    const finish = async (exitCode: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watching);
      options.signal.removeEventListener("abort", onAbort);
      await look();
      // Counted before anything is stopped: whatever is still alive now was left running.
      let leftRunning = 0;
      for (const pid of descendants.keys()) {
        try {
          process.kill(pid, "SIGKILL");
          leftRunning++;
        } catch {
          // Already gone.
        }
      }
      stopProcessGroup(child);
      // Whatever still holds its output can't hold the result.
      setTimeout(() => {
        child.stdout!.destroy();
        child.stderr!.destroy();
        const text = output.byteLength > keptOutputBytes ? `[…the start is cut]\n${output.subarray(output.byteLength - keptOutputBytes).toString("utf8")}` : output.toString("utf8");
        // The sandbox's own note on what it refused, so the model learns a path was off limits, not missing.
        resolve({ exitCode, output: SandboxManager.annotateStderrWithSandboxFailures(command, text), ended, leftRunning });
      }, 200);
    };
    const stopAll = (why: CommandResult["ended"]) => {
      if (ended !== "finished" || done) return;
      ended = why;
      void finish(null);
    };
    const timer = setTimeout(() => stopAll("timed_out"), options.timeoutMs);
    const onAbort = () => stopAll("stopped");
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) onAbort();
    child.on("exit", (exitCode) => void finish(exitCode));
    child.on("error", () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watching);
      resolve({ exitCode: null, output: "The command couldn't be started.", ended, leftRunning: 0 });
    });
  });
}

// The file tools' reads and writes, done inside the sandbox when it's there: the system, not a path check made a
// moment earlier, keeps them out of hubnx Agent's data. A folder swapped for a link between the check and the write
// once let a write land in the data folder (the tools reviews, 2026-11-13).

const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;

/** A file's bytes, read in the sandbox; refused past `limitBytes`. */
export async function readInSandbox(sandbox: Extract<Sandbox, { kind: "ready" }>, path: string, limitBytes: number): Promise<Buffer> {
  if (onWindows) return readInWindowsSandbox(path, limitBytes);
  // `test -f` first: a pipe or a device swapped in for the file is refused, never read from.
  const child = await spawnInSandbox(sandbox, `{ test -f ${quoted(path)} && ! test -L ${quoted(path)}; } || { echo "Operation not permitted, or not a plain file" >&2; exit 1; }; cat -- ${quoted(path)}`, {}, "ignore");
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let errors = "";
    const timer = setTimeout(() => {
      stopProcessGroup(child);
      reject(new Error("the file took too long to read"));
    }, 20_000);
    child.on("close", () => clearTimeout(timer));
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > limitBytes) {
        stopProcessGroup(child);
        reject(new Error("the file is larger than can be read whole"));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr!.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(refusal(errors)))));
    child.on("error", () => reject(new Error("the sandbox couldn't start")));
  });
}

/** Writes a file in the sandbox, whole: its folder made there, the text to a short temporary name beside it, then moved into place. */
export async function writeInSandbox(sandbox: Extract<Sandbox, { kind: "ready" }>, path: string, text: string): Promise<void> {
  if (onWindows) return writeInWindowsSandbox(path, text);
  const folder = path.slice(0, path.lastIndexOf("/")) || "/";
  // Short, so a file whose name is near the length limit can still be written.
  const temporary = `${folder}/.sh-${process.pid.toString(36)}${Date.now().toString(36)}.tmp`;
  const child = await spawnInSandbox(sandbox, `mkdir -p -- ${quoted(folder)} && cat > ${quoted(temporary)} && mv -f -- ${quoted(temporary)} ${quoted(path)} || { rm -f -- ${quoted(temporary)}; exit 1; }`, {}, "pipe");
  await finished(child, text);
}

/** The entries in a folder, listed in the sandbox: a folder swapped for a link to hubnx Agent's data is refused by the system. */
export async function listInSandbox(sandbox: Extract<Sandbox, { kind: "ready" }>, folder: string): Promise<{ readonly name: string; readonly kind: "file" | "folder" | "other"; readonly size: number }[]> {
  if (onWindows) return listInWindowsSandbox(folder);
  const format = platform() === "darwin" ? "stat -f '%HT|%z|%N'" : "stat -c '%F|%s|%n'";
  const child = await spawnInSandbox(sandbox, `cd -- ${quoted(folder)} && find . -mindepth 1 -maxdepth 1 -exec ${format} {} +`, {}, "ignore");
  return new Promise((resolve, reject) => {
    let out = "";
    let errors = "";
    child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(refusal(errors)));
      resolve(
        out.split("\n").flatMap((line) => {
          const [type, size, ...rest] = line.split("|");
          if (!type || rest.length === 0) return [];
          const kind = /^regular/i.test(type) ? "file" : /^directory/i.test(type) ? "folder" : "other";
          return [{ name: rest.join("|").replace(/^\.\//, ""), kind, size: Number(size) || 0 } as const];
        }),
      );
    });
    child.on("error", () => reject(new Error("the sandbox couldn't start")));
  });
}

/** Removes a file in the sandbox; a link is removed as a link, never what it points to. */
export async function removeInSandbox(sandbox: Extract<Sandbox, { kind: "ready" }>, path: string): Promise<void> {
  if (onWindows) return removeInWindowsSandbox(path);
  const child = await spawnInSandbox(sandbox, `rm -f -- ${quoted(path)}`, {}, "ignore");
  await finished(child);
}

function finished(child: ChildProcess, input?: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let errors = "";
    child.stderr!.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(refusal(errors)))));
    child.on("error", () => reject(new Error("the sandbox couldn't start")));
    if (input !== undefined) child.stdin!.end(input);
  });
}

/** A refused file operation in plain words, never the system's message with its paths. */
function refusal(errors: string): string {
  return /not permitted|permission denied/i.test(errors) ? "the system refused it: it's outside hubnx Agent's folder, or a file only the person may change" : /no such file/i.test(errors) ? "there's no such file" : "the file couldn't be changed";
}
