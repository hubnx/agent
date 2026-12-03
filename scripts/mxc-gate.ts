/**
 * Step 7's gate (docs/decisions/v1-step7.md › Built in order, 1): before anything is built, proves Microsoft's sandbox
 * (MXC's ProcessContainer, @microsoft/mxc-sdk 1.1.0) runs hubnx Agent's kind of command on GitHub's free Windows 11
 * runner, with hubnx Agent's rules: the files folder read-write, the data folder and the person's own files denied (also
 * through a junction made inside the files folder), no network, a time limit that ends everything a command started.
 * It records what the step's plan needs: the session (a session-0 caller can't start Node inside MXC: mxc#1465), the
 * build, MXC's own support answers, Node, git, PowerShell, Python, del and ren, DNS, and the time to first output.
 *
 *   node scripts/mxc-gate.ts <folder where @microsoft/mxc-sdk is installed> <label>
 *
 * Runs only on the runner (windows-mxc-gate.yml); prints every line, and PASS/FAIL for what the gate needs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { arch, release } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [installed, label = "arm64"] = process.argv.slice(2);
if (!installed) throw new Error("node scripts/mxc-gate.ts <folder with @microsoft/mxc-sdk installed> <label>");
// The SDK's few parts this gate uses (its own types: dist/v1/index.d.ts); it's installed on the runner only.
type ContainerRequest = { readonly command: string } & Record<string, unknown>;
type MxcProcess = {
  readonly standardOutput: NodeJS.ReadableStream | null;
  readonly standardError: NodeJS.ReadableStream | null;
  wait(): Promise<{ readonly exitCode: number; readonly timedOut: boolean }>;
  dispose(): void;
};
type Mxc = { spawn(request: ContainerRequest): Promise<MxcProcess>; probe(request: ContainerRequest): unknown; getAvailableBackends(): unknown };
const sdkEntry = createRequire(path.join(installed, "package.json")).resolve("@microsoft/mxc-sdk/v1");
const mxc = (await import(pathToFileURL(sdkEntry).href)) as Mxc;

let failed = false;
const say = (line: string) => console.log(`[${label}] ${line}`);
const check = (passed: boolean, what: string) => {
  say(`${passed ? "PASS" : "FAIL"}: ${what}`);
  if (!passed) failed = true;
};

// Where things are, as on a person's computer: the files folder in their home (a space and "ë" in its name), the data
// folder in AppData, a decoy among their documents.
const home = process.env["USERPROFILE"]!;
const tools = path.join(home, `hubnx Agent filës ${label}`);
const data = path.join(process.env["APPDATA"]!, `hubnx Agent gate ${label}`);
const documents = path.join(home, "Documents");
rmSync(tools, { recursive: true, force: true });
rmSync(data, { recursive: true, force: true });
mkdirSync(tools, { recursive: true });
mkdirSync(data, { recursive: true });
mkdirSync(documents, { recursive: true });
writeFileSync(path.join(data, "secret.txt"), "decoy-data-secret");
writeFileSync(path.join(documents, `decoy-${label}.txt`), "decoy-document-secret");
writeFileSync(path.join(tools, "script.js"), "require('node:fs').writeFileSync('from-node.txt', 'node-ran'); console.log('node-ok');");
// A junction the person (or a command) made inside the files folder, pointing at the data folder.
execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", path.join(tools, "link"), data], { stdio: "ignore" });

const session = (() => {
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${process.pid}).SessionId`], { encoding: "utf8" }).trim();
  } catch (error) {
    return `unknown (${String(error).slice(0, 100)})`;
  }
})();
say(`node ${process.version} ${arch()} · Windows ${release()} · session ${session}`);
say(`available backends: ${JSON.stringify(mxc.getAvailableBackends())}`);

// A server on this computer the sandbox must not reach.
const server = createServer((_request, response) => response.end("host-reached"));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;

// The runner's Node and Python live in its tool cache, which the sandbox (it allows only what it's given) can't read; on
// a person's computer they'd be in Program Files, which it can. So the gate gives their folders read-only, as
// hubnx Agent would give the folders of programs the person installed for themselves (the first run found this).
const nodeFolder = path.dirname(process.execPath);
const pythonFolders = (process.env["PATH"] ?? "").split(";").filter((entry) => /python/i.test(entry) && !/\\Scripts\\?$/i.test(entry));
const environment = {
  SystemRoot: process.env["SystemRoot"],
  SystemDrive: process.env["SystemDrive"],
  windir: process.env["windir"],
  ComSpec: process.env["ComSpec"],
  PATHEXT: process.env["PATHEXT"],
  LOCALAPPDATA: process.env["LOCALAPPDATA"],
  PATH: [path.join(process.env["SystemRoot"]!, "System32"), process.env["SystemRoot"], path.join(process.env["SystemRoot"]!, "System32", "WindowsPowerShell", "v1.0"), nodeFolder, "C:\\Program Files\\Git\\cmd", ...pythonFolders].join(";"),
  TEMP: path.join(tools, ".tmp"),
  TMP: path.join(tools, ".tmp"),
};
mkdirSync(path.join(tools, ".tmp"), { recursive: true });

function request(command: string, options: { readonly timeoutMs?: number; readonly enumerateRoot?: boolean } = {}): ContainerRequest {
  return {
    command: `cmd.exe /d /s /c "${command}"`,
    filesystem: { readwritePaths: [tools], readonlyPaths: [nodeFolder, ...pythonFolders], deniedPaths: [data, documents] },
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    ui: { disable: false, clipboard: "none" },
    containment: { type: "processcontainer", config: options.enumerateRoot === false ? {} : { filesystem: { enumeratePaths: [`${path.parse(tools).root}`] } } },
    timeoutMs: options.timeoutMs ?? 60_000,
    workingDirectory: tools,
    environment,
    inheritDefaultEnvironment: false,
  };
}

/** Runs one command in the sandbox: its output, exit, whether it timed out, and how long to its first output. */
async function sandboxed(command: string, options: { readonly timeoutMs?: number; readonly enumerateRoot?: boolean } = {}) {
  const started = Date.now();
  let firstOutputMs: number | null = null;
  let output = "";
  try {
    const child = await mxc.spawn(request(command, options));
    const collect = (chunk: Buffer | string) => {
      firstOutputMs ??= Date.now() - started;
      if (output.length < 200_000) output += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    };
    child.standardOutput?.on("data", collect);
    child.standardError?.on("data", collect);
    const result = await child.wait();
    child.dispose();
    return { exitCode: result.exitCode, timedOut: result.timedOut, output: output.trim(), firstOutputMs, totalMs: Date.now() - started, error: null as string | null };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return { exitCode: -1, timedOut: false, output: output.trim(), firstOutputMs, totalMs: Date.now() - started, error: `${code ?? ""} ${error instanceof Error ? error.message : String(error)}`.trim() };
  }
}

try {
  say(`probe: ${JSON.stringify(mxc.probe(request("echo probe"))).slice(0, 1500)}`);

  const first = await sandboxed("echo sandboxed-ok> out.txt && type out.txt");
  say(`first command: ${JSON.stringify(first)}`);
  check(first.exitCode === 0 && first.output.includes("sandboxed-ok"), `a command runs in the files folder (first output after ${first.firstOutputMs} ms, done in ${first.totalMs} ms)`);
  const second = await sandboxed("echo again");
  say(`second command: first output after ${second.firstOutputMs} ms, done in ${second.totalMs} ms`);

  const dataRead = await sandboxed(`type "${path.join(data, "secret.txt")}"`);
  check(!dataRead.output.includes("decoy-data-secret") && dataRead.exitCode !== 0, `hubnx Agent's data folder is refused (${dataRead.output.slice(0, 120)})`);
  const throughLink = await sandboxed("type link\\secret.txt");
  check(!throughLink.output.includes("decoy-data-secret"), `the data folder is refused through a junction inside the files folder (${throughLink.output.slice(0, 120)})`);
  const documentRead = await sandboxed(`type "${path.join(documents, `decoy-${label}.txt`)}"`);
  check(!documentRead.output.includes("decoy-document-secret"), `the person's documents are refused (${documentRead.output.slice(0, 120)})`);
  const dataWrite = await sandboxed(`echo planted> "${path.join(data, "planted.txt")}"`);
  check(dataWrite.exitCode !== 0, `nothing is written into the data folder (${dataWrite.output.slice(0, 120)})`);
  const listing = await sandboxed(`dir /b "${home}"`);
  say(`file names in the home folder (a known gap): exit ${listing.exitCode}, ${listing.output.split(/\r?\n/).slice(0, 8).join(" | ")}`);

  const web = await sandboxed("curl -s -m 8 https://example.com");
  check(!web.output.includes("Example Domain"), `no internet (exit ${web.exitCode})`);
  const host = await sandboxed(`curl -s -m 5 http://127.0.0.1:${port}/`);
  check(!host.output.includes("host-reached"), `not even this computer's own servers (exit ${host.exitCode})`);
  const dns = await sandboxed("nslookup example.com");
  say(`DNS (a gap to record): exit ${dns.exitCode}, ${dns.output.replace(/\s+/g, " ").slice(0, 200)}`);

  // A command that never ends, with a child of its own that keeps writing: once the time limit ends them, the file
  // stops growing (ping can't stand in: with no network it ends at once, as the first run found).
  const ticks = path.join(tools, "tick.txt");
  const tree = await sandboxed("start /b cmd /d /c \"for /l %i in (1,0,2) do @echo x>> tick.txt\" & for /l %j in (1,0,2) do @rem", { timeoutMs: 6_000 });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const sizeOf = () => (existsSync(ticks) ? statSync(ticks).size : 0);
  const settled = sizeOf();
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  check(tree.timedOut && settled > 0 && sizeOf() === settled, `the time limit ends the command and everything it started (timed out: ${tree.timedOut}, after ${tree.totalMs} ms; its child wrote ${settled} bytes, then nothing)`);

  const node = await sandboxed("node script.js && type from-node.txt");
  check(node.exitCode === 0 && node.output.includes("node-ok") && node.output.includes("node-ran"), `Node runs a script and writes a file (${node.output.slice(0, 160) || node.error})`);
  const nodeNoRoot = await sandboxed("node script.js", { enumerateRoot: false });
  say(`Node without listing the drive root: exit ${nodeNoRoot.exitCode}, ${nodeNoRoot.output.slice(0, 160) || nodeNoRoot.error}`);
  const files = await sandboxed("echo x> a.txt && ren a.txt b.txt && del b.txt && if not exist b.txt echo gone");
  check(files.output.includes("gone"), `del and ren work (${files.output.slice(0, 160)})`);
  const git = await sandboxed("git --version && git init -q repo && cd repo && git status --short && echo git-ok");
  check(git.output.includes("git-ok"), `native git works (${git.output.replace(/\s+/g, " ").slice(0, 160)})`);
  const powershell = await sandboxed('powershell -NoProfile -Command "Write-Output ps-ok"');
  say(`PowerShell (not used by hubnx Agent; recorded): exit ${powershell.exitCode}, ${powershell.output.slice(0, 160) || powershell.error}`);
  const python = await sandboxed("python --version");
  say(`Python: exit ${python.exitCode}, ${python.output.slice(0, 120) || python.error}`);
} catch (error) {
  failed = true;
  say(`FAILED: ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}`);
} finally {
  server.close();
  rmSync(tools, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
}
say(failed ? "the gate FAILED" : "the gate passed");
process.exit(failed ? 1 : 0);
