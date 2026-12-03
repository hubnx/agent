// A minimal MCP client for a local server over its standard input and output: JSON-RPC, one message a line
// (the MCP spec's stdio transport). Just what hubnx Agent uses: the handshake, listing tools, calling one, and
// canceling a call that ran past its time (the spec: a cancellation "may arrive after request processing has
// completed", so the result says it may still finish).

import type { SandboxedProcess } from "./sandbox.ts";

export type McpTool = { readonly name: string; readonly description: string; readonly inputSchema: Readonly<Record<string, unknown>> };

export type McpCallResult = { readonly text: string; readonly isError: boolean };

export type McpConnection = {
  listTools(): Promise<McpTool[]>;
  callTool(name: string, input: unknown, options: { readonly timeoutMs: number; readonly signal: AbortSignal }): Promise<McpCallResult | "timed_out">;
  /** What the server last wrote to its error output, for a plain-words failure. */
  lastErrors(): string;
  /** False once the server has stopped or the connection failed. */
  alive(): boolean;
  close(): void;
};

const longestLineBytes = 4_000_000;
const mostTools = 200;

export async function connectMcp(child: SandboxedProcess, options: { readonly timeoutMs: number }): Promise<McpConnection> {
  let nextId = 1;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let buffer = "";
  let errors = "";
  let closed = false;
  const fail = (why: string) => {
    closed = true;
    for (const { reject } of waiting.values()) reject(new Error(why));
    waiting.clear();
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > longestLineBytes && !buffer.includes("\n")) {
      fail("the server sent a message larger than hubnx Agent reads");
      child.stop();
      return;
    }
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line === "") continue;
      let message: { id?: unknown; result?: unknown; error?: { message?: unknown }; method?: unknown };
      try {
        message = JSON.parse(line);
      } catch {
        continue; // Not a message (a server printing to the wrong stream): skipped.
      }
      if (typeof message.id === "number" && waiting.has(message.id) && message.method === undefined) {
        const { resolve, reject } = waiting.get(message.id)!;
        waiting.delete(message.id);
        if (message.error) reject(new Error(typeof message.error.message === "string" ? message.error.message : "the server refused"));
        else resolve(message.result);
      } else if (message.id !== undefined && typeof message.method === "string") {
        // The server asking hubnx Agent something (sampling, roots): not offered, said plainly.
        write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "hubnx Agent doesn't offer this to tool servers" } });
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    errors = (errors + chunk).slice(-4_000);
  });
  child.on("exit", () => fail("the server stopped"));
  child.on("error", () => fail("the server couldn't be started"));
  // A server that closes its input but keeps running: a failed write ends the connection, never hubnx Agent.
  child.stdin.on("error", () => fail("the server stopped listening"));

  function write(message: unknown): void {
    if (closed) return;
    // A server that doesn't read what it's sent: not held for ever.
    if (child.stdin.writableLength > longestLineBytes) {
      fail("the server stopped reading");
      child.stop();
      return;
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (closed) return Promise.reject(new Error("the server isn't running"));
    const id = nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "It ran past its time" } });
        reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        waiting.delete(id);
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "Stopped by the person" } });
        reject(Object.assign(new Error("stopped"), { name: "AbortError" }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      });
      write({ jsonrpc: "2.0", id, method, params });
    });
  }

  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "hubnx Agent", version: "0.1" } }, options.timeoutMs);
  write({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    async listTools() {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10 && tools.length < mostTools; page++) {
        const result = (await request("tools/list", cursor ? { cursor } : {}, options.timeoutMs)) as { tools?: unknown; nextCursor?: unknown };
        for (const tool of Array.isArray(result?.tools) ? result.tools : []) {
          const entry = tool as { name?: unknown; description?: unknown; inputSchema?: unknown };
          if (typeof entry.name !== "string") continue;
          tools.push({ name: entry.name, description: typeof entry.description === "string" ? entry.description : "", inputSchema: typeof entry.inputSchema === "object" && entry.inputSchema !== null ? (entry.inputSchema as Record<string, unknown>) : { type: "object" } });
        }
        if (typeof result?.nextCursor !== "string") break;
        cursor = result.nextCursor;
      }
      return tools.slice(0, mostTools);
    },
    async callTool(name, input, call) {
      try {
        const result = (await request("tools/call", { name, arguments: input ?? {} }, call.timeoutMs, call.signal)) as { content?: unknown; isError?: unknown };
        const parts = Array.isArray(result?.content) ? result.content : [];
        const text = parts.map((part: { type?: unknown; text?: unknown }) => (part.type === "text" && typeof part.text === "string" ? part.text : `[${typeof part.type === "string" ? part.type : "something"} the server sent, not shown]`)).join("\n");
        return { text, isError: result?.isError === true };
      } catch (error) {
        if ((error as Error).name === "TimeoutError") return "timed_out";
        throw error;
      }
    },
    lastErrors: () => errors.trim(),
    alive: () => !closed,
    close() {
      closed = true;
      child.stdin.end();
    },
  };
}
