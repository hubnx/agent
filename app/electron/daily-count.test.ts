// The opt-in daily count (docs/decisions/v1-step8.md › Decided 4): what's sent, when, and that a check never sends to
// the real address.
import { describe, expect, it } from "vitest";
import { countAddress, countAddressFor, countDue, countSystem } from "./daily-count.ts";

describe("the daily count", () => {
  it("sends the random number, the version and the kind of computer, and nothing else", () => {
    const sent = new URL(countAddress("https://agent.hubnx.com/c", { id: "3f2a", version: "0.1.0", system: countSystem("win32") }));
    expect(sent.origin + sent.pathname).toBe("https://agent.hubnx.com/c");
    expect([...sent.searchParams.keys()]).toEqual(["i", "v", "s"]);
    expect(Object.fromEntries(sent.searchParams)).toEqual({ i: "3f2a", v: "0.1.0", s: "windows" });
    expect([countSystem("darwin"), countSystem("linux")]).toEqual(["mac", "linux"]);
  });

  it("sends once a day at most, and again after a clock set back", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    expect(countDue(null, now)).toBe(true);
    expect(countDue("2026-12-03T08:00:00Z", now)).toBe(false);
    expect(countDue("2026-12-02T15:00:00Z", now)).toBe(true);
    expect(countDue("2026-12-04T08:00:00Z", now)).toBe(true);
    expect(countDue("not a time", now)).toBe(true);
  });

  it("goes to the real address only from an install: a check uses its stand-in or sends nothing", () => {
    expect(countAddressFor({ checking: false, standIn: "http://127.0.0.1:4158/c" })).toBe("https://agent.hubnx.com/c");
    expect(countAddressFor({ checking: true, standIn: "http://127.0.0.1:4158/c" })).toBe("http://127.0.0.1:4158/c");
    expect(countAddressFor({ checking: true, standIn: undefined })).toBeNull();
  });
});

// Step 8's fresh review, privacy: the count turned off while a day's look is under way.
describe("step 8's review: turning the count off mid-look", () => {
  it("sends nothing after off, leaves no number behind, and a new yes sends at once with a new number", async () => {
    const { mkdtemp, readdir, rm } = await import("node:fs/promises");
    const { createServer } = await import("node:http");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { startDailyCount } = await import("./daily-count.ts");
    const folder = await mkdtemp(path.join(tmpdir(), "surehand-count-"));
    const ids: string[] = [];
    let release: (() => void) | null = null;
    const server = createServer((request, response) => {
      ids.push(new URL(request.url ?? "/", "http://x").searchParams.get("i") ?? "");
      // The first request is held until the count has been turned off.
      if (ids.length === 1) release = () => response.end();
      else response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    let on = true;
    const count = startDailyCount({ folder, address: `http://127.0.0.1:${port}/c`, version: "0.1.0", system: "mac", on: () => on });
    try {
      for (let tries = 0; tries < 50 && release === null; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
      on = false;
      await count.forget();
      release!();
      for (let tries = 0; tries < 25; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await readdir(folder)).toEqual([]);
      on = true;
      await count.lookNow();
      for (let tries = 0; tries < 50 && ids.length < 2; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ids).toHaveLength(2);
      expect(ids[1]).not.toBe(ids[0]);
    } finally {
      count.stop();
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
