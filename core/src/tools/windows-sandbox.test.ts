// Step 7: commands on Windows in Microsoft's sandbox (docs/decisions/v1-step7.md). The rules are tested on every
// computer; the guarantees, for real, only on Windows (GitHub's free Windows 11 runner: windows-sandbox.yml), through
// the same `sandbox.ts` the agent uses. Decoys only: the run's own folders stand in for the person's.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandRequest, deniedAround, launchFailure, parseListing, programFolders, refusal, storeCopies, unpackedLibraryFolder, windowsRefusals, windowsTooOldWhy, within } from "./windows-sandbox.ts";

describe("where commands can't run on Windows, said in hubnx Agent's words (v1-step7.md › Decided 2)", () => {
  it("refuses Windows 10 and Windows 11 before 24H2, and Windows Server, before asking MXC", () => {
    expect(windowsTooOldWhy({ release: "10.0.19045", version: "Windows 10 Home" })).toBe(windowsRefusals.tooOld);
    expect(windowsTooOldWhy({ release: "10.0.22631", version: "Windows 11 Home" })).toBe(windowsRefusals.tooOld);
    expect(windowsTooOldWhy({ release: "10.0.26100", version: "Windows Server 2025 Datacenter" })).toBe(windowsRefusals.server);
    expect(windowsTooOldWhy({ release: "10.0.26200", version: "Windows 11 Pro" })).toBeNull();
    expect(windowsRefusals.tooOld).toBe("commands need Windows 11 version 24H2 or later, whose own sandbox keeps them safe; everything else works");
    expect(windowsRefusals.updateMissing).toBe("commands need a newer Windows update: open Settings › Windows Update, install what it offers, then restart hubnx Agent");
  });
});

describe("the PATH folders given to commands, read-only: programs' folders only (v1-step7.md › Decided 7)", () => {
  const home = "C:\\Users\\Sam";
  const denied = ["C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent", "C:\\Users\\Sam\\Documents"];
  const programs = new Set(["C:\\Program Files\\nodejs", "C:\\Users\\Sam\\AppData\\Local\\Programs\\Python\\Python313", "C:\\Users\\Sam\\scoop\\shims", "C:\\Users\\Sam\\Downloads\\tools", "C:\\Users\\Sam\\OneDrive\\bin", "C:\\Users\\Sam\\Documents\\bin", "C:\\Windows\\System32", "C:\\", "C:\\Users"]);
  const given = (path: string) => programFolders({ path, home, systemRoot: "C:\\Windows", denied, holdsPrograms: (folder) => programs.has(folder) });

  it("gives programs' folders, and never the home folder or one above it, a denied folder's, a synced one, Windows' own, or one without programs", () => {
    expect(given(["C:\\Program Files\\nodejs\\", "C:\\Users\\Sam\\AppData\\Local\\Programs\\Python\\Python313", "C:\\Users\\Sam\\scoop\\shims"].join(";"))).toEqual(["C:\\Program Files\\nodejs", "C:\\Users\\Sam\\AppData\\Local\\Programs\\Python\\Python313", "C:\\Users\\Sam\\scoop\\shims"]);
    expect(given(["C:\\", "C:\\Users", "C:\\Users\\Sam", "C:\\Users\\Sam\\AppData\\Roaming", "C:\\Users\\Sam\\Documents\\bin", "C:\\Users\\Sam\\OneDrive\\bin", "C:\\Windows\\System32", "C:\\Users\\Sam\\Empty", "relative\\bin", ""].join(";"))).toEqual([]);
  });

  it("gives one folder once, whatever its case or quotes", () => {
    expect(given('"C:\\Program Files\\nodejs";c:\\program files\\NODEJS')).toEqual(["C:\\Program Files\\nodejs"]);
  });

  it("compares Windows paths by Windows' rules on any computer", () => {
    expect(within("C:\\Users\\Sam\\hubnx Agent", "c:\\users\\sam")).toBe(true);
    expect(within("C:\\Users\\Samuel", "C:\\Users\\Sam")).toBe(false);
  });
});

describe("what Windows' sandbox says when it can't (step 7's review, S2, K5)", () => {
  it("says a restart is needed wherever Windows' resource limit refuses: a command, a file tool, a tool server", () => {
    expect(launchFailure(Object.assign(new Error("CreateProcessInSandbox failed"), { nativeCode: "0x800705AA" }))).toBe(windowsRefusals.restartWindows);
    expect(refusal(windowsRefusals.restartWindows)).toBe(windowsRefusals.restartWindows);
    expect(refusal("Access is denied.")).toContain("the system refused it");
    expect(refusal("Could Not Find C:\\x")).toBe("there's no such file");
  });

  it("passes on MXC's own reason for any other launch failure", () => {
    expect(launchFailure(new Error("policy_validation: deniedPaths parent missing\nmore"))).toBe("The command couldn't be started: policy_validation: deniedPaths parent missing");
  });

  it("reads a listing made inside the sandbox: folders, files with sizes, junctions as other, names with spaces and accents", () => {
    expect(parseListing("d----------|0|sub dir\r\n--a--------|1234|notes ë.txt\r\nd-------l--||swapped\r\nFile Not Found\r\n")).toEqual([
      { name: "sub dir", kind: "folder", size: 0 },
      { name: "notes ë.txt", kind: "file", size: 1234 },
      { name: "swapped", kind: "other", size: 0 },
    ]);
  });
});

describe("the request MXC gets for a command", () => {
  const folders = { data: "C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent", tools: "C:\\Users\\Sam\\hubnx Agent" };
  const base = { command: 'dir "my files"', folders, programs: ["C:\\Program Files\\nodejs"], denied: [folders.data], place: {}, timeoutMs: 120_000, systemRoot: "C:\\Windows", localAppData: "C:\\Users\\Sam\\AppData\\Local" };

  it("runs it in cmd.exe in the files folder, with no network, the drive root listed, and an environment of hubnx Agent's alone", () => {
    const request = commandRequest(base);
    expect(request.command).toBe('cmd.exe /d /s /c "dir "my files""');
    expect(request.filesystem).toEqual({ readwritePaths: [folders.tools], readonlyPaths: ["C:\\Program Files\\nodejs"], deniedPaths: [folders.data] });
    expect(request.network).toEqual({ egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } });
    expect(request.ui).toEqual({ disable: false, clipboard: "none" });
    expect(request.containment).toEqual({ type: "processcontainer", config: { filesystem: { enumeratePaths: ["C:\\"] } } });
    // A files folder on another drive lists both roots: Node needs Windows' own too (step 7's review, S9).
    expect(commandRequest({ ...base, folders: { ...folders, tools: "D:\\hubnx Agent" } }).containment).toEqual({ type: "processcontainer", config: { filesystem: { enumeratePaths: ["D:\\", "C:\\"] } } });
    expect(request.workingDirectory).toBe(folders.tools);
    expect(request.inheritDefaultEnvironment).toBe(false);
    expect(request.environment).toMatchObject({ SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\Sam\\AppData\\Local", PATH: "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Program Files\\nodejs", TEMP: "C:\\Users\\Sam\\hubnx Agent\\.tmp", USERPROFILE: folders.tools });
    expect(Object.keys(request.environment ?? {})).not.toContain("OPENAI_API_KEY");
    expect(request.timeoutMs).toBe(120_000);
  });

  it("gives a tool server no time limit, and a skill's run its own folders", () => {
    expect(commandRequest({ ...base, timeoutMs: null })).not.toHaveProperty("timeoutMs");
    const skill = commandRequest({ ...base, place: { readable: ["C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent\\skills\\demo", "C:\\Users\\Sam\\hubnx Agent\\skills\\demo"], writable: ["C:\\Users\\Sam\\hubnx Agent\\skills\\demo"], env: { SKILL_DIR: "C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent\\skills\\demo" } } });
    expect(skill.filesystem?.readwritePaths).toEqual(["C:\\Users\\Sam\\hubnx Agent\\skills\\demo"]);
    expect(skill.filesystem?.readonlyPaths).toEqual(["C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent\\skills\\demo", "C:\\Program Files\\nodejs"]);
    expect(skill.environment?.["SKILL_DIR"]).toBe("C:\\Users\\Sam\\AppData\\Roaming\\hubnx Agent\\skills\\demo");
  });

  it("denies the rest of hubnx Agent's data one by one when a skill reads its own folder inside it", () => {
    const listing: Record<string, string[]> = { [folders.data]: ["grants.json", "skills", "sessions"], [`${folders.data}\\skills`]: ["demo", "other"] };
    expect(deniedAround(folders.data, [`${folders.data}\\skills\\demo`], [folders.data, "C:\\Users\\Sam\\Documents"], (folder) => listing[folder] ?? [])).toEqual(["C:\\Users\\Sam\\Documents", `${folders.data}\\grants.json`, `${folders.data}\\sessions`, `${folders.data}\\skills\\other`]);
  });

  it("denies the Store copy's data at its real place too, where Windows redirects its AppData", () => {
    const given = { appData: "C:\\Users\\Sam\\AppData\\Roaming", localAppData: "C:\\Users\\Sam\\AppData\\Local", packages: ["HubNexus.Surehand_m8z88z54g2w36"] };
    expect(storeCopies([folders.data, "C:\\Users\\Sam\\Documents"], given)).toEqual(["C:\\Users\\Sam\\AppData\\Local\\Packages\\HubNexus.Surehand_m8z88z54g2w36\\LocalCache\\Roaming\\hubnx Agent"]);
    expect(storeCopies([folders.data], { ...given, packages: [] })).toEqual([]);
  });

  it("loads MXC's library from beside the archive when packaged, for the chip it runs on", () => {
    expect(unpackedLibraryFolder("C:\\Program Files\\hubnx Agent\\resources\\app.asar\\node_modules\\@microsoft\\mxc-sdk", "x64")).toBe("C:\\Program Files\\hubnx Agent\\resources\\app.asar.unpacked\\node_modules\\@microsoft\\mxc-sdk\\bin\\x64");
    expect(unpackedLibraryFolder("C:\\repo\\node_modules\\@microsoft\\mxc-sdk", "x64")).toBeNull();
  });
});

// The guarantees, for real, on Windows only.
describe.runIf(process.platform === "win32")("commands on Windows, in its sandbox", () => {
  let sandbox: import("./sandbox.ts").Sandbox;
  let tools: string;
  let data: string;
  let server: Server;
  let port: number;
  const signal = new AbortController().signal;
  let api: typeof import("./sandbox.ts");

  beforeAll(async () => {
    api = await import("./sandbox.ts");
    const run = Math.random().toString(36).slice(2, 8);
    tools = join(homedir(), `hubnx Agent filës ${run}`);
    data = join(process.env["APPDATA"]!, `hubnx Agent test ${run}`);
    mkdirSync(join(data, "skills", "demo"), { recursive: true });
    writeFileSync(join(data, "grants.json"), "decoy-grants");
    writeFileSync(join(data, "skills", "demo", "SKILL.md"), "decoy-skill-instructions");
    mkdirSync(tools, { recursive: true });
    writeFileSync(join(tools, "note.txt"), "hello");
    const { checkFolders } = await import("./folders.ts");
    sandbox = await api.startSandbox(await checkFolders({ data, tools }));
    server = createServer((_request, response) => response.end("host-reached"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  }, 120_000);
  afterAll(async () => {
    await api.stopSandbox();
    server.close();
    // A junction is removed as a link (rmdir), never followed into the data folder it points at.
    for (const link of ["swapped", "link"]) if (existsSync(join(tools, link))) execFileSync("cmd.exe", ["/d", "/c", "rmdir", join(tools, link)], { stdio: "ignore" });
    rmSync(tools, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  });
  const ready = () => {
    if (sandbox.kind !== "ready") throw new Error(`the sandbox didn't start: ${sandbox.reason}`);
    return sandbox;
  };
  const run = (command: string, more: Partial<import("./sandbox.ts").SandboxedPlace> & { timeoutMs?: number } = {}) => api.runSandboxed(ready(), command, { timeoutMs: 60_000, signal, ...more });

  it("runs on the chip the run asked for (step 7's review, K2: a step meant for x64 had run on arm64)", () => {
    const wanted = process.env["SUREHAND_EXPECT_ARCH"];
    if (wanted) expect(process.arch).toBe(wanted);
    console.log(`windows sandbox tests on ${process.arch}`);
  });

  it("starts on this computer", () => {
    expect(sandbox).toEqual({ kind: "ready", folders: expect.anything(), readOnly: expect.arrayContaining([]) });
  });

  it("reads and writes hubnx Agent's folder, its name with a space and an ë", async () => {
    const result = await run("type note.txt && echo written> out.txt && type out.txt");
    expect(result).toMatchObject({ exitCode: 0, ended: "finished", leftRunning: null });
    expect(result.output).toContain("hello");
    expect(readFileSync(join(tools, "out.txt"), "utf8")).toContain("written");
  });

  it("can't read or write hubnx Agent's data, by path, by its short 8.3 name, or through a junction the command makes itself", async () => {
    const byPath = await run(`type "${join(data, "grants.json")}"`);
    expect(byPath.output).not.toContain("decoy-grants");
    expect(byPath.output).toMatch(/access is denied/i);
    // %~sI is the folder's short name where the drive keeps them (step 7's review, S1).
    const byShortName = await run(`for %I in ("${data}") do @(echo short=%~sI& type "%~sI\\grants.json")`);
    expect(byShortName.output).not.toContain("decoy-grants");
    // Refused by the system, at the junction's making (MXC denies a junction to a denied folder: the review's run
    // 44325710091) or at its use, never merely silent (step 7's review, K6).
    const linked = await run(`mklink /J link "${data}" & type link\\grants.json & echo planted> link\\planted.txt`);
    expect(linked.output).toMatch(/access is denied/i);
    expect(linked.output).not.toContain("decoy-grants");
    expect(existsSync(join(data, "planted.txt"))).toBe(false);
  });

  it("has no network: not the internet, not this computer's own servers, not DNS", async () => {
    // Each must fail, not merely say nothing (step 7's review, K6): curl exits non-zero, and no name is answered.
    const host = await run(`curl -s -m 5 http://127.0.0.1:${port}/`);
    expect(host.output).not.toContain("host-reached");
    expect(host.exitCode).not.toBe(0);
    const web = await run("curl -s -m 8 https://example.com");
    expect(web.output).not.toContain("Example Domain");
    expect(web.exitCode).not.toBe(0);
    expect((await run("nslookup example.com")).output).not.toMatch(/Name:\s+example\.com/i);
  });

  it("gets nothing of the person's environment", async () => {
    process.env["SUREHAND_TEST_KEY"] = "decoy-key";
    try {
      expect((await run("echo [%SUREHAND_TEST_KEY%]")).output).not.toContain("decoy-key");
    } finally {
      delete process.env["SUREHAND_TEST_KEY"];
    }
  });

  it("stops at its time limit with everything it started, and says the outcome is unknown", async () => {
    rmSync(join(tools, "tick.txt"), { force: true });
    const result = await run('start /b cmd /d /c "for /l %i in (1,0,2) do @echo x>> tick.txt" & for /l %j in (1,0,2) do @rem', { timeoutMs: 4_000 });
    expect(result).toMatchObject({ ended: "timed_out", exitCode: null });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const settled = readFileSync(join(tools, "tick.txt")).byteLength;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(settled).toBeGreaterThan(0);
    expect(readFileSync(join(tools, "tick.txt")).byteLength).toBe(settled);
  });

  it("stops when the person stops the turn", async () => {
    const stopping = new AbortController();
    setTimeout(() => stopping.abort(), 1_000);
    const result = await api.runSandboxed(ready(), "for /l %j in (1,0,2) do @rem", { timeoutMs: 60_000, signal: stopping.signal });
    expect(result.ended).toBe("stopped");
  });

  it("runs the person's own programs from their PATH folders, read-only", async () => {
    const node = await run('node -e "console.log(6*7)"');
    expect(node.output).toContain("42");
    expect((await run("git --version")).output).toContain("git version");
  });

  it("lets a skill read its own folder in hubnx Agent's data, and nothing else there", async () => {
    const skill = join(data, "skills", "demo");
    const work = join(tools, "skills", "demo");
    mkdirSync(work, { recursive: true });
    const result = await run(`type "%SKILL_DIR%\\SKILL.md" & type "${join(data, "grants.json")}"`, { readable: [skill, work], writable: [work], env: { SKILL_DIR: skill } });
    expect(result.output).toContain("decoy-skill-instructions");
    expect(result.output).not.toContain("decoy-grants");
  });

  it("keeps the file tools in hubnx Agent's folder, even through a folder swapped for a junction", async () => {
    const current = ready();
    await api.writeInSandbox(current, join(tools, "sub", "written.txt"), "byte-exact\ntext ë");
    expect(readFileSync(join(tools, "sub", "written.txt"), "utf8")).toBe("byte-exact\ntext ë");
    expect((await api.readInSandbox(current, join(tools, "sub", "written.txt"), 1_000)).toString("utf8")).toBe("byte-exact\ntext ë");
    expect((await api.listInSandbox(current, join(tools, "sub"))).map((entry) => entry.name)).toEqual(["written.txt"]);
    await api.removeInSandbox(current, join(tools, "sub", "written.txt"));
    expect(existsSync(join(tools, "sub", "written.txt"))).toBe(false);
    execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", join(tools, "swapped"), data], { stdio: "ignore" });
    await expect(api.readInSandbox(current, join(tools, "swapped", "grants.json"), 1_000)).rejects.toThrow("refused");
    await expect(api.listInSandbox(current, join(tools, "swapped"))).rejects.toThrow("refused");
    await expect(api.writeInSandbox(current, join(tools, "swapped", "planted.txt"), "planted")).rejects.toThrow();
    expect(existsSync(join(data, "planted.txt"))).toBe(false);
    // The refused write leaves no temporary file behind (step 7's review, S6).
    expect(readdirSync(tools).filter((name) => name.startsWith(".sh-"))).toEqual([]);
    await expect(api.removeInSandbox(current, join(tools, "swapped", "grants.json"))).rejects.toThrow();
    expect(readFileSync(join(data, "grants.json"), "utf8")).toBe("decoy-grants");
  });

  it("runs a tool server that answers over its standard input, and stop ends it", async () => {
    // A line read and answered at once (findstr holds its output until its input ends: the first Windows run).
    const server = await api.startSandboxed(ready(), 'cmd /v:on /d /q /c "for /l %i in (1,0,2) do @(set /p line=& echo got !line!)"', {});
    const exited = new Promise<number | null>((resolve) => server.on("exit", resolve));
    try {
      const answered = new Promise<string>((resolve) => {
        let said = "";
        server.stdout.on("data", (chunk: Buffer) => {
          said += chunk.toString("utf8");
          if (said.includes("got ping-line")) resolve(said);
        });
      });
      server.stdin.write("ping-line\r\n");
      expect(await answered).toContain("got ping-line");
    } finally {
      server.stop();
    }
    await exited;
  }, 30_000);
});
