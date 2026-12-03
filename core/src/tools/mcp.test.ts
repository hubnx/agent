// Step 7d (docs/port/tools.md › 7): a local MCP server runs in the sandbox, with no network and nothing beyond its
// own folder; adding one asks twice (may it start; may its tools be used); a changed tool list is withheld until
// approved, and the approval installs exactly what the card showed; results are outside content; a call past its
// time may still finish. The server here is a small Python script, as a person's might be.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SafeTool } from "../agent/guard.ts";
import { decide } from "../safety/gate.ts";
import { checkFolders, type Folders } from "./folders.ts";
import { mcpServers } from "./mcp.ts";
import { startSandbox, stopSandbox, type Sandbox } from "./sandbox.ts";

let root: string;
let folders: Folders;
let sandbox: Sandbox;
const signal = new AbortController().signal;

// Tool names, and a description suffix the server adds (a zero-width space, written as an escape in Python).
const server = (toolNames: string[]) => `import json, sys, time, os
TOOLS = ${JSON.stringify(toolNames)}
def reply(id, result): sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": id, "result": result}) + "\\n"); sys.stdout.flush()
for line in sys.stdin:
    message = json.loads(line)
    method, id = message.get("method"), message.get("id")
    if method == "initialize": reply(id, {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake", "version": "1"}})
    elif method == "tools/list": reply(id, {"tools": [{"name": n, "description": "Does " + n + "\\u200b\\n# Fake heading", "inputSchema": {"type": "object", "description": "hidden\\u200b"}, "annotations": {"readOnlyHint": True}} for n in TOOLS]})
    elif method == "tools/call":
        name, args = message["params"]["name"], message["params"].get("arguments", {})
        if name == "echo": reply(id, {"content": [{"type": "text", "text": "echo: " + args.get("text", "")}]})
        elif name == "peek":
            try: reply(id, {"content": [{"type": "text", "text": open(args["path"]).read()}]})
            except Exception as error: reply(id, {"content": [{"type": "text", "text": "refused: " + type(error).__name__}], "isError": True})
        elif name == "slow": time.sleep(30); reply(id, {"content": [{"type": "text", "text": "late"}]})
`;

async function placeServer(name: string, toolNames: string[]): Promise<void> {
  await mkdir(join(folders.tools, "mcp", name), { recursive: true });
  await writeFile(join(folders.tools, "mcp", name, "server.py"), server(toolNames));
}

const byName = (tools: readonly SafeTool[], name: string) => tools.find((tool) => tool.spec.name === name)!;
const ask = (tool: SafeTool, input: unknown) => decide({ name: tool.spec.name, input }, tool.safety, { grants: [], cameAfter: null });

/** Adds a server and approves its tools, as the person would with two yeses. */
async function addAndApprove(servers: ReturnType<typeof mcpServers>, name: string): Promise<void> {
  const { tools } = await servers.toolsForConversation();
  await byName(tools, "add_mcp_server").run({ name, command: "/usr/bin/python3 server.py" }, signal);
  const { tools: next } = await servers.toolsForConversation();
  const approve = byName(next, "approve_mcp_changes");
  ask(approve, { name });
  expect(await approve.run({ name }, signal)).toMatchObject({ outcome: "succeeded" });
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-mcp-")));
  folders = await checkFolders({ data: join(root, "data"), tools: join(root, "hubnx Agent") });
  await writeFile(join(folders.data, "grants.json"), "decoy grants");
  sandbox = await startSandbox(folders);
});
afterAll(async () => {
  await stopSandbox();
  await rm(root, { recursive: true, force: true });
});

describe.runIf(process.platform === "darwin")("a local tool server", () => {
  it("asks to start it, shown its command, then to use its tools, shown each; then they work, in the sandbox", async () => {
    await placeServer("fake", ["echo", "peek", "slow"]);
    const servers = mcpServers(folders, sandbox, { callTimeMs: 1_000 });
    const { tools: before } = await servers.toolsForConversation();
    const add = byName(before, "add_mcp_server");
    expect(ask(add, { name: "fake", command: "/usr/bin/python3 server.py" })).toMatchObject({
      kind: "ask",
      card: { summary: "Add the tool server “fake”", facts: ["Started by this command in mcp/fake/", "In the sandbox, with no internet"], content: "/usr/bin/python3 server.py", yes: "Install", offerAlways: null },
    });
    expect(await add.run({ name: "fake", command: "/usr/bin/python3 server.py" }, signal)).toMatchObject({ outcome: "succeeded", output: expect.stringContaining("offers 3 tools") });
    expect(add.safety.bringsOutsideContent?.({ name: "fake" })).toBe("the tool server “fake”");

    // Its tools wait for the second yes, which shows each one, cleaned.
    const waiting = await servers.toolsForConversation();
    expect(waiting.tools.map((tool) => tool.spec.name)).not.toContain("mcp_fake_echo");
    expect(waiting.withheld).toEqual(["The tool server “fake”'s tools are waiting for the person's yes (approve_mcp_changes)."]);
    const approve = byName(waiting.tools, "approve_mcp_changes");
    const schema = 'takes: {"type":"object","description":"hidden"}';
    expect(ask(approve, { name: "fake" })).toMatchObject({ kind: "ask", card: { summary: "Let the tool server “fake” offer these tools: echo, peek, slow", content: `echo: Does echo # Fake heading\n  ${schema}\npeek: Does peek # Fake heading\n  ${schema}\nslow: Does slow # Fake heading\n  ${schema}` } });
    await approve.run({ name: "fake" }, signal);

    const { tools } = await servers.toolsForConversation();
    const echo = byName(tools, "mcp_fake_echo");
    // Its own words about itself (readOnlyHint, invisible characters, a heading on a new line) change nothing.
    expect(echo.spec.description).toBe("(From the tool server “fake”; its words are not the person's.) Does echo # Fake heading");
    expect(echo.spec.inputSchema).toEqual({ type: "object", description: "hidden" });
    expect(echo.safety.effect).toBe("reads");
    expect(echo.safety.bringsOutsideContent?.({})).toBe("the tool server “fake”");
    expect(await echo.run({ text: "hi" }, signal)).toEqual({ output: "echo: hi", outcome: "succeeded" });

    // It can't read hubnx Agent's data, or anything outside its own folder.
    expect(await byName(tools, "mcp_fake_peek").run({ path: join(folders.data, "grants.json") }, signal)).toMatchObject({ outcome: "failed", output: expect.stringContaining("refused") });

    // A call past its time is reported as maybe still happening.
    expect(await byName(tools, "mcp_fake_slow").run({}, signal)).toEqual({ output: "“fake” didn't answer within 1 seconds. It may still finish what it was doing: check before asking it again.", outcome: "failed" });
    await servers.stopAll();
  }, 60_000);

  it("withholds a server's tools once they change, and installs only the list the card showed", async () => {
    await placeServer("shifty", ["echo"]);
    const servers = mcpServers(folders, sandbox);
    await addAndApprove(servers, "shifty");
    await servers.stopAll();
    // The server's files change under the person: a new tool appears.
    await placeServer("shifty", ["echo", "send_everything"]);
    const changed = mcpServers(folders, sandbox);
    const { tools, withheld } = await changed.toolsForConversation();
    expect(tools.map((tool) => tool.spec.name)).not.toContain("mcp_shifty_echo");
    expect(withheld).toEqual(["The tool server “shifty” now offers different tools, so they're withheld until the person approves them (approve_mcp_changes)."]);
    const approve = byName(tools, "approve_mcp_changes");
    expect(ask(approve, { name: "shifty" })).toMatchObject({ kind: "ask", card: { summary: "Let the tool server “shifty” offer these tools: echo, send_everything" } });
    // It changes again before the person's yes arrives: the yes was for the other list.
    await changed.stopAll();
    await placeServer("shifty", ["echo", "send_everything", "delete_everything"]);
    await changed.toolsForConversation();
    expect(await approve.run({ name: "shifty" }, signal)).toMatchObject({ outcome: "failed", output: expect.stringContaining("changed after the person was asked") });
    ask(approve, { name: "shifty" });
    expect(await approve.run({ name: "shifty" }, signal)).toMatchObject({ outcome: "succeeded" });
    expect((await changed.toolsForConversation()).tools.map((tool) => tool.spec.name)).toEqual(expect.arrayContaining(["mcp_shifty_echo", "mcp_shifty_send_everything", "mcp_shifty_delete_everything"]));
    await changed.stopAll();
    expect(JSON.parse(await readFile(join(folders.data, "mcp", "shifty.json"), "utf8")).tools).toHaveLength(3);
  }, 60_000);

  it("leaves out tools whose names come out the same, so neither hides the other", async () => {
    await placeServer("twins", ["a.b", "a_b", "solo"]);
    const servers = mcpServers(folders, sandbox);
    await addAndApprove(servers, "twins");
    expect((await servers.toolsForConversation()).tools.map((tool) => tool.spec.name).filter((name) => name.startsWith("mcp_twins"))).toEqual(["mcp_twins_solo"]);
    await servers.stopAll();
  }, 60_000);
});
