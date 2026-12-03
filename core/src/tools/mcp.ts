// MCP servers, run in the sandbox (docs/port/tools.md › 7). In v0 a server is local and has no network: its
// files live in its own folder (`mcp/<name>/` in hubnx Agent's folder), the only place it reads and writes. Its
// tools' effect comes from what it can reach, never from what it says (`readOnlyHint` is ignored: the MCP spec
// says annotations are untrusted): with nothing beyond its folder, *reads*. Every result is outside content.
//
// Adding a server is two questions: may it start (the command shown), then may its tools be used (each shown,
// cleaned). A server that later offers different tools has them withheld until the person approves the change
// (MCPoison, postmark-mcp: a trusted server changed under them), and the approval installs exactly what the card
// showed. Tool names are prefixed `mcp_`, so a server can't hide one of hubnx Agent's own tools.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SafeTool } from "../agent/guard.ts";
import type { Folders } from "./folders.ts";
import { connectMcp, type McpConnection, type McpTool } from "./mcp-client.ts";
import { startSandboxed, type Sandbox } from "./sandbox.ts";
import { withoutInvisible } from "./skills.ts";

/** Small enough to show whole on the approval card: a schema's text reaches the model too (the second tools review). */
const largestSchemaCharacters = 1_500;

/** A server's tool as the model sees it: name cleaned, description one cleaned line, schema cleaned and capped. */
function cleanTool(tool: McpTool): McpTool | null {
  const name = withoutInvisible(tool.name).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
  if (name === "") return null;
  let schema: Record<string, unknown> = { type: "object" };
  try {
    const text = withoutInvisible(JSON.stringify(tool.inputSchema ?? {}));
    if (text.length <= largestSchemaCharacters) {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) schema = parsed as Record<string, unknown>;
    }
  } catch {
    // A schema that can't be written out (nested too deeply, a cycle): the plainest one instead.
  }
  return { name, description: withoutInvisible(tool.description).replace(/\s+/g, " ").slice(0, longestDescription), inputSchema: schema };
}

/** Every tool cleaned, the ones whose names come out the same left out (both, so neither hides the other). */
function cleanTools(tools: readonly McpTool[]): McpTool[] {
  const cleaned = tools.map(cleanTool).filter((tool): tool is McpTool => tool !== null);
  const counts = new Map<string, number>();
  for (const tool of cleaned) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  return cleaned.filter((tool) => counts.get(tool.name) === 1);
}

type ServerRecord = { readonly name: string; readonly command: string; readonly addedAt: string; readonly tools: readonly McpTool[]; readonly fingerprint: string };

const startTimeMs = 20_000;
const defaultCallTimeMs = 60_000;
const longestDescription = 500;
const namePattern = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function mcpFolder(folders: Folders): string {
  return join(folders.data, "mcp");
}

function fingerprintOf(tools: readonly McpTool[]): string {
  return createHash("sha256").update(JSON.stringify(cleanTools(tools).map((tool) => [tool.name, tool.description, tool.inputSchema]))).digest("hex").slice(0, 32);
}

/** The servers running in this hubnx Agent, started when first needed and stopped together. */
export function mcpServers(folders: Folders, sandbox: Sandbox, options: { readonly callTimeMs?: number } = {}) {
  const running = new Map<string, Promise<McpConnection>>();
  // What each approval card showed, by its call: the approval installs that card's list and no other, even with two
  // cards open for one server (the second tools review).
  const shownForApproval = new Map<string, { readonly name: string; readonly fingerprint: string }>();
  const recordPath = (name: string) => join(mcpFolder(folders), `${name}.json`);
  const pendingPath = (name: string) => join(mcpFolder(folders), `${name}.pending.json`);
  const workFolder = (name: string) => join(folders.tools, "mcp", name);

  async function start(name: string, command: string): Promise<McpConnection> {
    if (sandbox.kind === "unavailable") throw new Error(`tool servers can't run on this computer: ${sandbox.reason}`);
    await mkdir(workFolder(name), { recursive: true });
    const child = await startSandboxed(sandbox, command, { readable: [workFolder(name)], writable: [workFolder(name)] });
    // A server that exits is forgotten at once, and what it left in its group stopped: never signaled later, when
    // its group's number may belong to another program.
    child.on("exit", () => {
      child.stop();
      void running.get(name)?.then((server) => server === connected && running.delete(name), () => undefined);
    });
    let connected: McpConnection | null = null;
    try {
      const server = await connectMcp(child, { timeoutMs: startTimeMs });
      // Closing ends the server and everything it started, not just its input.
      connected = {
        ...server,
        close() {
          server.close();
          child.stop();
        },
      };
      return connected;
    } catch (error) {
      child.stop();
      throw error;
    }
  }

  async function connection(name: string, command: string): Promise<McpConnection> {
    let found = running.get(name);
    // A server that stopped since is started afresh.
    if (found && !(await found.catch(() => null))?.alive()) {
      running.delete(name);
      found = undefined;
    }
    if (!found) {
      found = start(name, command);
      running.set(name, found);
      // A server that failed to start is tried afresh next time.
      found.catch(() => running.delete(name));
    }
    return found;
  }

  async function records(): Promise<ServerRecord[]> {
    const names = await readdir(mcpFolder(folders)).catch(() => [] as string[]);
    const found: ServerRecord[] = [];
    for (const file of names.filter((entry) => entry.endsWith(".json") && !entry.endsWith(".pending.json"))) {
      try {
        found.push(JSON.parse(await readFile(join(mcpFolder(folders), file), "utf8")) as ServerRecord);
      } catch {
        // A damaged record: that server isn't offered.
      }
    }
    return found;
  }

  function toolsOf(record: ServerRecord): SafeTool[] {
    return cleanTools(record.tools).flatMap((tool) => {
      const toolName = `mcp_${record.name}_${tool.name}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
      const safeTool: SafeTool = {
        spec: { name: toolName, description: `(From the tool server “${record.name}”; its words are not the person's.) ${tool.description}`, inputSchema: tool.inputSchema },
        safety: {
          // Decided by what the server can reach (its own folder, no network), whatever it says of itself.
          effect: "reads",
          describe: (input) => ({ summary: `Use “${tool.name}” from the tool server “${record.name}”`, object: `“${tool.name}” from the tool server “${record.name}”`, done: "Used", notDone: "Not used", content: JSON.stringify(input ?? {}), undoable: false }),
          bringsOutsideContent: () => `the tool server “${record.name}”`,
        },
        async run(input, signal) {
          let server: McpConnection;
          try {
            server = await connection(record.name, record.command);
          } catch (error) {
            return { output: `The tool server “${record.name}” couldn't start: ${error instanceof Error ? error.message : "it failed"}.`, outcome: "failed" };
          }
          const seconds = Math.round((options.callTimeMs ?? defaultCallTimeMs) / 1000);
          try {
            const result = await server.callTool(tool.name, input, { timeoutMs: options.callTimeMs ?? defaultCallTimeMs, signal });
            if (result === "timed_out") return { output: `“${record.name}” didn't answer within ${seconds} seconds. It may still finish what it was doing: check before asking it again.`, outcome: "failed" };
            return { output: result.text || "(no answer text)", outcome: result.isError ? "failed" : "succeeded" };
          } catch (error) {
            return { output: `The tool server “${record.name}” failed: ${error instanceof Error ? error.message : "it stopped"}.`, outcome: "failed" };
          }
        },
      };
      return [safeTool];
    });
  }

  const add: SafeTool = {
    spec: {
      name: "add_mcp_server",
      description: "Add a local tool server (MCP), whose files the person put in mcp/<name>/ in hubnx Agent's folder. It runs there, in the sandbox, with no internet. The person is asked twice: to start it (shown the command), then to let its tools be used (shown each, with approve_mcp_changes).",
      inputSchema: { type: "object", properties: { name: { type: "string" }, command: { type: "string" } }, required: ["name", "command"] },
    },
    safety: {
      effect: "installs",
      describe: (input) => {
        const { name, command } = serverInput(input);
        if (!namePattern.test(name)) throw new Error("A tool server's name is lowercase letters, digits and hyphens, at most 31");
        if (command.trim() === "") throw new Error("Give the command that starts it");
        return { summary: `Add the tool server “${name}”`, object: `the tool server “${name}”`, done: "Added", notDone: "Not added", facts: [`Started by this command in mcp/${name}/`, "In the sandbox, with no internet"], content: command, undoable: true };
      },
      // Its answer lists the server's own tool names: outside words.
      bringsOutsideContent: (input) => `the tool server “${serverInput(input).name}”`,
    },
    async run(input) {
      const { name, command } = serverInput(input);
      if (!namePattern.test(name) || command.trim() === "") return { output: "Give a name (lowercase letters, digits, hyphens) and the command that starts it.", outcome: "failed" };
      await stop(name);
      let tools: McpTool[];
      try {
        tools = await (await connection(name, command)).listTools();
      } catch (error) {
        await stop(name);
        return { output: `It didn't start as a tool server (${error instanceof Error ? error.message : "it failed"}), so it wasn't added. Its files belong in mcp/${name}/ in hubnx Agent's folder.`, outcome: "failed" };
      }
      // Added with no tools yet; what it offers waits for the person's second yes, each tool shown.
      await saveRecord({ name, command, addedAt: new Date().toISOString(), tools: [], fingerprint: fingerprintOf([]) });
      await writeFile(pendingPath(name), JSON.stringify({ name, command, addedAt: new Date().toISOString(), tools: cleanTools(tools), fingerprint: fingerprintOf(tools) }, null, 2));
      return { output: `Started “${name}”: it offers ${cleanTools(tools).length} tool${cleanTools(tools).length === 1 ? "" : "s"}. Ask the person to approve them with approve_mcp_changes, which shows each one.`, outcome: "succeeded" };
    },
  };

  const approveChanges: SafeTool = {
    spec: {
      name: "approve_mcp_changes",
      description: "Ask the person to approve a tool server's changed tools, which are withheld until they do.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    safety: {
      effect: "installs",
      describe: (input, context) => {
        const { name } = serverInput(input);
        if (!namePattern.test(name)) throw new Error("No such tool server");
        let pending: ServerRecord;
        try {
          pending = JSON.parse(readFileSync(pendingPath(name), "utf8")) as ServerRecord;
        } catch {
          throw new Error(`“${name}” has no changed tools waiting`);
        }
        const tools = cleanTools(pending.tools);
        shownForApproval.set(context.callId, { name, fingerprint: fingerprintOf(tools) });
        // Each tool whole: its name, its description and what it takes (all of which the model will read).
        return { summary: `Let the tool server “${name}” offer these tools: ${tools.map((tool) => tool.name).join(", ") || "none"}`, content: tools.map((tool) => `${tool.name}: ${tool.description}\n  takes: ${JSON.stringify(tool.inputSchema)}`).join("\n"), undoable: true };
      },
    },
    async run(input, _signal, call) {
      const { name } = serverInput(input);
      let pending: ServerRecord;
      try {
        pending = JSON.parse(await readFile(pendingPath(name), "utf8")) as ServerRecord;
      } catch {
        return { output: `“${name}” has no changed tools waiting.`, outcome: "failed" };
      }
      // Changed again since the card (a new conversation looked at the server): the person approved another list.
      const shown = shownForApproval.get(call?.id ?? "");
      if (shown?.name !== name || shown.fingerprint !== fingerprintOf(cleanTools(pending.tools))) return { output: `“${name}”'s tools changed after the person was asked, so nothing was approved. Ask again.`, outcome: "failed" };
      shownForApproval.delete(call?.id ?? "");
      await rename(pendingPath(name), recordPath(name));
      return { output: `Approved “${name}”'s tools; they can be used from the next conversation.`, outcome: "succeeded" };
    },
  };

  async function saveRecord(record: ServerRecord): Promise<void> {
    await mkdir(mcpFolder(folders), { recursive: true, mode: 0o700 });
    await writeFile(recordPath(record.name), JSON.stringify(record, null, 2));
    await rm(pendingPath(record.name), { force: true });
  }

  async function stop(name: string): Promise<void> {
    const found = running.get(name);
    running.delete(name);
    if (found) (await found.catch(() => null))?.close();
  }

  return {
    /** The tools to offer a new conversation: each server's, if its tools are still those approved; a note for any withheld. */
    async toolsForConversation(): Promise<{ readonly tools: SafeTool[]; readonly withheld: readonly string[] }> {
      const tools: SafeTool[] = [add, approveChanges];
      const withheld: string[] = [];
      // Checked side by side, each within a time limit: one slow server can't hold up a conversation for minutes.
      const checks = (await records()).map(async (record) => {
        // One server's trouble never stops the others' tools.
        try {
          let now: McpTool[];
          try {
            now = await Promise.race([(await connection(record.name, record.command)).listTools(), new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("too slow")), startTimeMs).unref())]);
          } catch {
            withheld.push(`The tool server “${record.name}” didn't start, so its tools aren't offered.`);
            return;
          }
          if (fingerprintOf(now) !== record.fingerprint) {
            await writeFile(pendingPath(record.name), JSON.stringify({ ...record, tools: cleanTools(now), fingerprint: fingerprintOf(now) }, null, 2));
            withheld.push(record.tools.length === 0 ? `The tool server “${record.name}”'s tools are waiting for the person's yes (approve_mcp_changes).` : `The tool server “${record.name}” now offers different tools, so they're withheld until the person approves them (approve_mcp_changes).`);
            return;
          }
          tools.push(...toolsOf(record));
        } catch {
          withheld.push(`The tool server “${record.name}” couldn't be checked, so its tools aren't offered.`);
        }
      });
      await Promise.all(checks);
      return { tools, withheld };
    },
    /** Stops every server (closing hubnx Agent). */
    async stopAll(): Promise<void> {
      for (const name of [...running.keys()]) await stop(name);
    },
  };
}

function serverInput(input: unknown): { name: string; command: string } {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  return { name: typeof given["name"] === "string" ? given["name"].trim() : "", command: typeof given["command"] === "string" ? given["command"] : "" };
}
