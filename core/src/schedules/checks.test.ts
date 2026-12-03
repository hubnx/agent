import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { textOfPage } from "../web/page-text.ts";
import { feedItems, parseCheck, runCheck as checkAnywhere, type CheckSpec, type CheckState } from "./checks.ts";

// The local server is this computer, which a check never reaches unless allowed (web/fetch.ts).
const runCheck = (spec: CheckSpec, saved: CheckState, signal: AbortSignal) => checkAnywhere(spec, saved, signal, { allowAddress: (address) => address === "127.0.0.1" });

// A local web server: the checks fetch for real, nothing leaves this computer.
let server: Server;
let base: string;
const pages = new Map<string, { status: number; body: string; delayMs?: number }>();
beforeAll(async () => {
  server = createServer((request, response) => {
    const page = pages.get(request.url ?? "") ?? { status: 404, body: "" };
    setTimeout(() => {
      response.writeHead(page.status, { "content-type": "text/html; charset=utf-8" });
      response.end(page.body);
    }, page.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const signal = new AbortController().signal;
const rss = (titles: string[]) =>
  `<?xml version="1.0"?><rss><channel><title>News</title>${titles.map((title, i) => `<item><title><![CDATA[${title}]]></title><link>https://example.com/${i}</link><guid>id-${title}</guid></item>`).join("")}</channel></rss>`;

describe("a feed check", () => {
  it("remembers what's there on its first look, then finds only newer items", async () => {
    pages.set("/feed", { status: 200, body: rss(["Older", "Oldest"]) });
    const spec: CheckSpec = { kind: "feed_new_items", url: `${base}/feed` };
    const first = await runCheck(spec, null, signal);
    expect(first).toMatchObject({ kind: "first_look", summary: expect.stringContaining("has 2 items") });
    expect(await runCheck(spec, first.state, signal)).toMatchObject({ kind: "nothing_new" });
    pages.set("/feed", { status: 200, body: rss(["Rates cut & bonds rally", "Older", "Oldest"]) });
    const found = await runCheck(spec, first.state, signal);
    expect(found).toMatchObject({ kind: "found", outsideContent: expect.stringContaining("the feed 127.0.0.1"), finding: expect.stringContaining("1 new item") });
    // The headline as the feed has it, its title a link: shown, never summarized.
    expect(found.kind === "found" && found.finding).toContain("- [Rates cut & bonds rally](https://example.com/0)");
  });

  it("reads Atom entries, with their link in an attribute", () => {
    const atom = `<feed><entry><id>urn:1</id><title type="html">Hello &amp; welcome</title><link rel="alternate" href="https://example.org/a?x=1&amp;y=2"/></entry></feed>`;
    expect(feedItems(atom)).toEqual([{ id: "urn:1", title: "Hello & welcome", link: "https://example.org/a?x=1&y=2" }]);
  });
});

describe("a page check", () => {
  it("finds a change and says which lines are new, ignoring scripts and styles", async () => {
    pages.set("/page", { status: 200, body: "<html><style>p{}</style><script>var t = Date.now()</script><p>Price: $120</p><p>In stock</p></html>" });
    const spec: CheckSpec = { kind: "page_changed", url: `${base}/page` };
    const first = await runCheck(spec, null, signal);
    expect(first.kind).toBe("first_look");
    expect(await runCheck(spec, first.state, signal)).toMatchObject({ kind: "nothing_new" });
    pages.set("/page", { status: 200, body: "<html><p>Price: $99</p><p>In stock</p></html>" });
    expect(await runCheck(spec, first.state, signal)).toMatchObject({ kind: "found", finding: expect.stringMatching(/New or changed lines:\nPrice: \$99$/) });
  });

  it("fails loudly, never 'nothing new', when the page can't be read", async () => {
    await expect(runCheck({ kind: "page_changed", url: `${base}/gone` }, null, signal)).rejects.toThrow("isn't there (not found)");
    pages.set("/broken", { status: 503, body: "" });
    await expect(runCheck({ kind: "page_changed", url: `${base}/broken` }, null, signal)).rejects.toThrow("broken is having trouble");
  });

  it("reads a page's text a line per block", () => {
    expect(textOfPage("<h1>Title</h1><!-- hidden --><div>One &amp; two<br>three</div>")).toBe("Title\nOne & two\nthree");
  });
});

describe("parseCheck", () => {
  it("takes web addresses only", () => {
    expect(parseCheck({ kind: "page_changed", url: "file:///etc/passwd" })).toContain("full web address");
    expect(parseCheck({ kind: "feed_new_items", url: "not a url" })).toContain("full web address");
    expect(parseCheck(undefined)).toEqual({ kind: "always" });
    expect(parseCheck({ kind: "script", code: "…" })).toContain('"always", "page_changed"');
  });
});

// The schedules review (2026-11-13): each test names the finding it guards.
describe("checks after the schedules review", () => {
  it("never reports a long feed's old items as new: every item it lists is remembered (finding 1)", async () => {
    const titles = Array.from({ length: 700 }, (_, i) => `Episode ${700 - i}`);
    pages.set("/archive", { status: 200, body: rss(titles) });
    const spec: CheckSpec = { kind: "feed_new_items", url: `${base}/archive` };
    const first = await runCheck(spec, null, signal);
    expect(await runCheck(spec, first.state, signal)).toMatchObject({ kind: "nothing_new" });
    pages.set("/archive", { status: 200, body: rss(["Episode 701", ...titles]) });
    const found = await runCheck(spec, first.state, signal);
    expect(found).toMatchObject({ kind: "found", finding: expect.stringContaining("1 new item") });
  });

  it("reads 2 MB of unclosed tags in well under a second, so a hostile page can't freeze hubnx Agent (finding 2)", () => {
    for (const unit of ["<svg>x", "<!--x", "<<x", "<p x", "<script>x"]) {
      const started = performance.now();
      textOfPage(unit.repeat(Math.floor(2_000_000 / unit.length)));
      expect(performance.now() - started).toBeLessThan(1_500);
    }
    for (const unit of ["<item><title>x", "<entry><id>x"]) {
      const started = performance.now();
      feedItems(`<rss>${unit.repeat(Math.floor(2_000_000 / unit.length))}</rss>`);
      expect(performance.now() - started).toBeLessThan(1_500);
    }
  });

  it("fails when a feed's address sends a web page instead, never 'nothing new' (finding 10)", async () => {
    pages.set("/feed-now-login", { status: 200, body: "<html><body>Please sign in</body></html>" });
    await expect(runCheck({ kind: "feed_new_items", url: `${base}/feed-now-login` }, { seen: ["x"] }, signal)).rejects.toThrow("didn't send a feed");
  });

  it("says what a refusal means in words, never a bare number (finding 12)", async () => {
    for (const [status, words] of [[403, "refused hubnx Agent (it may need signing in)"], [429, "asked hubnx Agent to check less often"], [410, "is gone for good"], [418, "refused the request"]] as const) {
      pages.set(`/status-${status}`, { status, body: "" });
      await expect(runCheck({ kind: "page_changed", url: `${base}/status-${status}` }, null, signal)).rejects.toThrow(words);
    }
  });

  it("remembers a page as short fingerprints, not its text (finding 11)", async () => {
    pages.set("/long", { status: 200, body: `<p>${"word ".repeat(300_000)}</p>` });
    const first = await runCheck({ kind: "page_changed", url: `${base}/long` }, null, signal);
    expect(JSON.stringify(first.state).length).toBeLessThan(1_000);
  });
});
