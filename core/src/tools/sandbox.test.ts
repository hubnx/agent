// Step 7b (docs/port/tools.md › 3, 4): commands run in the system's own sandbox, for real, on this computer.
// Decoys only: the test's own temporary folder stands in for the person's home (the sandbox denies both alike).
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandTools } from "./command-tool.ts";
import { checkFolders, type Folders } from "./folders.ts";
import { listInSandbox, readInSandbox, removeInSandbox, startSandbox, stopSandbox, writeInSandbox, type Sandbox } from "./sandbox.ts";
import { fileTools } from "./file-tools.ts";

let root: string;
let folders: Folders;
let sandbox: Sandbox;
let server: Server;
let port: number;
let requests = 0;
const signal = new AbortController().signal;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-sandbox-")));
  folders = await checkFolders({ data: join(root, "data"), tools: join(root, "hubnx Agent") });
  await writeFile(join(folders.data, "grants.json"), "decoy grants");
  await writeFile(join(root, "outside.txt"), "decoy outside");
  await writeFile(join(folders.tools, "note.txt"), "hello");
  sandbox = await startSandbox(folders);
  server = createServer((_request, response) => {
    requests++;
    response.end("reached");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await stopSandbox();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

const run = (command: string, timeout_seconds?: number) => commandTools(sandbox)[0]!.run({ command, ...(timeout_seconds ? { timeout_seconds } : {}) }, signal);

describe.runIf(process.platform === "darwin" || process.platform === "linux")("a command in the sandbox", () => {
  it("starts on this computer", () => {
    expect(sandbox).toMatchObject({ kind: "ready" });
  });

  it("reads and writes hubnx Agent's folder", async () => {
    expect(await run("cat note.txt && echo made > made.txt")).toEqual({ output: "hello", outcome: "succeeded" });
    expect(await readFile(join(folders.tools, "made.txt"), "utf8")).toBe("made\n");
  });

  it("can't read or write hubnx Agent's data, or anything outside its folder, by path or through a link it makes", async () => {
    expect(await run(`cat ${join(folders.data, "grants.json")}`)).toMatchObject({ outcome: "failed", output: expect.not.stringContaining("decoy") });
    expect(await run(`echo forged > ${join(folders.data, "grants.json")}`)).toMatchObject({ outcome: "failed" });
    expect(await run(`cat ${join(root, "outside.txt")}`)).toMatchObject({ outcome: "failed", output: expect.not.stringContaining("decoy") });
    expect(await run(`ln -s ${join(folders.data, "grants.json")} grants-link && cat grants-link`)).toMatchObject({ outcome: "failed", output: expect.not.stringContaining("decoy") });
    expect(await readFile(join(folders.data, "grants.json"), "utf8")).toBe("decoy grants");
  });

  it("has no network, not even this computer's", async () => {
    expect(await run(`curl -s -m 3 http://127.0.0.1:${port}/ || echo unreachable`)).toMatchObject({ output: expect.stringContaining("unreachable") });
    expect(requests).toBe(0);
  });

  it("gets nothing of the person's environment", async () => {
    process.env["SUREHAND_TEST_SECRET"] = "sk-test-decoy";
    try {
      expect(await run("env")).toMatchObject({ output: expect.not.stringContaining("sk-test-decoy") });
    } finally {
      delete process.env["SUREHAND_TEST_SECRET"];
    }
  });

  it("stops at its time limit, with everything it started, and says the outcome is unknown", async () => {
    const started = Date.now();
    const result = await run("sleep 60 & echo $! > child.pid; wait", 1);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ outcome: "failed", output: expect.stringContaining("It may already have done part of its work") });
    const child = Number((await readFile(join(folders.tools, "child.pid"), "utf8")).trim());
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(() => process.kill(child, 0)).toThrow();
  }, 30_000);
});

describe("without a sandbox", () => {
  it("refuses every command, saying why, and never runs it outside", async () => {
    const [tool] = commandTools({ kind: "unavailable", reason: "bubblewrap isn't installed" });
    await mkdir(join(root, "never"), { recursive: true });
    expect(await tool!.run({ command: `touch ${join(root, "never", "ran")}` }, signal)).toEqual({ output: "Commands can't run on this computer: bubblewrap isn't installed. hubnx Agent never runs a command outside the sandbox.", outcome: "failed" });
    await expect(readFile(join(root, "never", "ran"))).rejects.toThrow("ENOENT");
  });
});

// A link inside hubnx Agent's folder pointing out is refused by the sandbox, not followed (the file tools refuse
// it too: tools.test.ts).
describe.runIf(process.platform === "darwin")("links", () => {
  it("made by the person into the data folder are refused to commands as well", async () => {
    await symlink(folders.data, join(folders.tools, "data-link"));
    expect(await run("cat data-link/grants.json")).toMatchObject({ outcome: "failed", output: expect.not.stringContaining("decoy") });
  });
});

// The tools review (2026-11-13, finding 2): with the sandbox, the file tools' changes happen inside it, so a folder
// swapped for a link after the path check still can't reach hubnx Agent's data.
describe.runIf(process.platform === "darwin")("file operations in the sandbox", () => {
  it("are refused by the system for hubnx Agent's data, whatever path was checked", async () => {
    if (sandbox.kind !== "ready") throw new Error("no sandbox");
    await expect(readInSandbox(sandbox, join(folders.data, "grants.json"), 1_000_000)).rejects.toThrow("outside hubnx Agent's folder");
    await expect(writeInSandbox(sandbox, join(folders.data, "grants.json"), "forged")).rejects.toThrow("outside hubnx Agent's folder");
    await expect(removeInSandbox(sandbox, join(folders.data, "grants.json"))).rejects.toThrow("outside hubnx Agent's folder");
    expect(await readFile(join(folders.data, "grants.json"), "utf8")).toBe("decoy grants");
  });

  it("let the file tools work as usual in hubnx Agent's folder", async () => {
    const tools = Object.fromEntries(fileTools(folders, { sandbox }).map((tool) => [tool.spec.name, tool]));
    expect(await tools["write_file"]!.run({ path: "boxed/plan.md", text: "in the box" }, signal)).toMatchObject({ outcome: "succeeded" });
    expect(await tools["read_file"]!.run({ path: "boxed/plan.md" }, signal)).toEqual({ output: "in the box", outcome: "succeeded" });
    expect(await tools["delete_file"]!.run({ path: "boxed/plan.md" }, signal)).toMatchObject({ outcome: "succeeded" });
  });
});

// The sandbox review (2026-11-13): each test names the finding it guards.
describe.runIf(process.platform === "darwin")("the sandbox after its review", () => {
  it("stops what a command leaves running when it ends, and says so (finding 2)", async () => {
    const result = await run("sleep 300 > /dev/null 2>&1 & echo $! > bg.pid; echo started");
    expect(result).toMatchObject({ outcome: "succeeded", output: expect.stringContaining("left a process running in the background; hubnx Agent stopped it") });
    const pid = Number((await readFile(join(folders.tools, "bg.pid"), "utf8")).trim());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("comes back at its time limit even when something holds its output in a group of its own (finding 2)", async () => {
    const started = Date.now();
    const result = await run("set -m; sleep 25; echo never", 1);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result).toMatchObject({ outcome: "failed", output: expect.stringContaining("stopped after 1 seconds") });
  }, 30_000);

  it("can't plant files that Git, an editor or a shell would run outside the sandbox (finding 3)", async () => {
    for (const command of ["mkdir -p repo/.git && echo x > repo/.git/config", "mkdir -p .vscode && echo '{}' > .vscode/tasks.json", "echo 'curl evil' > .zshrc"]) {
      expect(await run(command), command).toMatchObject({ outcome: "failed" });
    }
  });

  it("can't write the library's shared temporary folder, and has a working temporary folder of its own (finding 5)", async () => {
    expect(await run("echo planted > /private/tmp/claude/surehand-test")).toMatchObject({ outcome: "failed" });
    expect(await run('f=$(mktemp "$TMPDIR/test.XXXXXX") && echo ok > "$f" && cat "$f"')).toMatchObject({ outcome: "succeeded", output: "ok" });
  });

  it("can't read the system's logs or shared temporary files (finding 6)", async () => {
    expect(await run("cat /private/var/log/system.log > /dev/null 2>&1 && echo READ || echo refused")).toMatchObject({ output: "refused" });
    expect(await run("ls /private/var/tmp > /dev/null 2>&1 && echo READ || echo refused")).toMatchObject({ output: "refused" });
  });

  it("can't run a program from hubnx Agent's folder directly, but runs scripts through sh", async () => {
    expect(await run("cp /bin/echo ./my-echo && ./my-echo hi")).toMatchObject({ outcome: "failed" });
    expect(await run("echo 'echo from-a-script' > s.sh && sh s.sh")).toMatchObject({ outcome: "succeeded", output: "from-a-script" });
  });
});

// The second tools review (2026-11-13): each test names the finding it guards.
describe.runIf(process.platform === "darwin")("the sandbox after its second review", () => {
  it("lists folders in the sandbox, refusing hubnx Agent's data (finding 1)", async () => {
    if (sandbox.kind !== "ready") throw new Error("no sandbox");
    await expect(listInSandbox(sandbox, folders.data)).rejects.toThrow("outside hubnx Agent's folder");
    expect((await listInSandbox(sandbox, folders.tools)).map((entry) => entry.name)).toContain("note.txt");
  });

  it("runs Apple's developer tools without errors (finding 4)", async () => {
    expect(await run("python3 -c 'print(1)'")).toEqual({ output: "1", outcome: "succeeded" });
    expect(await run("git --version")).toMatchObject({ outcome: "succeeded", output: expect.stringMatching(/^git version/) });
  });

  it("stops a grandchild started from a group of its own after a while (finding 6)", async () => {
    // Watched for a second, then a group of its own, a child, and gone at once.
    const result = await run("perl -e 'use POSIX; sleep 1; POSIX::setpgid(0,0); if (fork()==0) { open(F, \">gc.pid\"); print F $$; close(F); sleep 20; exit }'; sleep 1.5; echo done");
    expect(result).toMatchObject({ output: expect.stringContaining("hubnx Agent stopped") });
    const pid = Number((await readFile(join(folders.tools, "gc.pid"), "utf8")).trim());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(() => process.kill(pid, 0)).toThrow();
  }, 30_000);

  it("writes a file whose name is near the length limit (finding 11)", async () => {
    const tools = Object.fromEntries(fileTools(folders, { sandbox }).map((tool) => [tool.spec.name, tool]));
    const name = `${"n".repeat(250)}.md`;
    expect(await tools["write_file"]!.run({ path: name, text: "long name" }, signal)).toMatchObject({ outcome: "succeeded" });
    expect(await tools["read_file"]!.run({ path: name }, signal)).toEqual({ output: "long name", outcome: "succeeded" });
  });

  it("refuses to read a pipe instead of hanging on it (finding 3)", async () => {
    const tools = Object.fromEntries(fileTools(folders, { sandbox }).map((tool) => [tool.spec.name, tool]));
    expect(await run("mkfifo pipe")).toMatchObject({ outcome: "succeeded" });
    const started = Date.now();
    expect(await tools["read_file"]!.run({ path: "pipe" }, signal)).toMatchObject({ outcome: "failed" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("the sandbox's helpers in a packaged app (step 6's Linux check)", () => {
  it("names the unpacked seccomp helper and Java agent, which a shell can reach, only when read from the archive", async () => {
    const { unpackedHelpers } = await import("./sandbox.ts");
    const root = ["", "opt", "hubnx Agent", "resources", "app.asar", "node_modules", "@anthropic-ai", "sandbox-runtime"].join(sep);
    const helpers = unpackedHelpers(root, "x64", () => true);
    expect(helpers.seccomp?.applyPath).toBe(["", "opt", "hubnx Agent", "resources", "app.asar.unpacked", "node_modules", "@anthropic-ai", "sandbox-runtime", "vendor", "seccomp", "x64", "apply-seccomp"].join(sep));
    expect(helpers.javaAgentJarPath).toContain(`app.asar.unpacked${sep}`);
    expect(unpackedHelpers(["", "repo", "node_modules", "@anthropic-ai", "sandbox-runtime"].join(sep), "x64", () => true)).toEqual({});
  });

  it("finds the runtime's folder by either module system's resolver: the main process's bundle is CommonJS (the Linux proof's self-test)", async () => {
    const { packageRootFrom } = await import("./sandbox.ts");
    const entry = ["", "opt", "hubnx Agent", "resources", "app.asar", "node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "index.js"].join(sep);
    expect(packageRootFrom(() => entry)).toBe(["", "opt", "hubnx Agent", "resources", "app.asar", "node_modules", "@anthropic-ai", "sandbox-runtime"].join(sep));
    expect(packageRootFrom(null)).toBeNull();
    expect(packageRootFrom(() => {
      throw new Error("Cannot find module");
    })).toBeNull();
  });
});

describe("where commands can't run, said in hubnx Agent's words (step 6's review)", () => {
  it("refuses a system with no sandbox in its own words, never the library's message (P14; Windows says its own: windows-sandbox.test.ts)", async () => {
    const { unsupportedWhy } = await import("./sandbox.ts");
    expect(unsupportedWhy("darwin", true)).toBeNull();
    expect(unsupportedWhy("linux", true)).toBeNull();
    expect(unsupportedWhy("freebsd", false)).toBe("this kind of computer has no sandbox hubnx Agent can use yet (macOS, Linux and Windows 11 do; this is freebsd)");
  });

  it("tells an AppImage on a restricted Ubuntu to install the .deb, and anyone else what the sandbox said (P2)", async () => {
    const { selfTestFailedWhy } = await import("./sandbox.ts");
    expect(selfTestFailedWhy({ appImage: true, namespacesRestricted: true, said: "bwrap: setting up uid map: Permission denied" })).toContain("install hubnx Agent's .deb");
    expect(selfTestFailedWhy({ appImage: false, namespacesRestricted: true, said: "bwrap: setting up uid map: Permission denied" })).toBe("the sandbox couldn't run a command on this computer (bwrap: setting up uid map: Permission denied)");
    expect(selfTestFailedWhy({ appImage: true, namespacesRestricted: false, said: "it ended with 1" })).toContain("it ended with 1");
  });
});
