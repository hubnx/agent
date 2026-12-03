// The checks' screen watcher (app-run.ts): it must see the checked app by the name the app really has. The update proof
// looked for "Surehand" while it ran "Surehand Check" (2026-11-18 to 2026-11-20), so it could never see it in front.
import { afterEach, describe, expect, it, vi } from "vitest";
import { screenWatcher } from "./app-run.ts";
import { productNames } from "./package.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("the checks' screen watcher", () => {
  it("sees the check build in front and on screen by packaging's own name for it, and no other app", async () => {
    vi.useFakeTimers();
    const fronts = ["Code", "Finder", productNames.check, "Code"];
    const windows = [["Code", "Dock"], ["Code", productNames.check], ["Code"]];
    const watcher = screenWatcher([productNames.check], { windowsOnScreen: true, every: 100, readFront: () => fronts.shift() ?? "Code", readWindows: async () => windows.shift() ?? ["Code"] });
    expect(watcher.before).toBe("Code");
    await vi.advanceTimersByTimeAsync(2_000);
    const { seen, reads } = watcher.stop();
    expect(seen).toEqual([`${productNames.check} was the frontmost app`, `${productNames.check} had a window on screen`]);
    expect(reads.front).toBe(20);
    expect(reads.windows).toBeGreaterThanOrEqual(2);
  });

  it("is blind to the check build under the release's name, which is why the proof watches the check build's own", async () => {
    vi.useFakeTimers();
    const watcher = screenWatcher([productNames.release], { windowsOnScreen: true, every: 100, readFront: () => productNames.check, readWindows: async () => [productNames.check] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(watcher.stop().seen).toEqual([]);
  });

  it("counts only the reads that answered, so a watcher that can't read is told apart from one that saw nothing", async () => {
    vi.useFakeTimers();
    const watcher = screenWatcher([productNames.check], { windowsOnScreen: true, every: 100, readFront: () => null, readWindows: async () => Promise.reject(new Error("no window list")) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(watcher.stop()).toEqual({ seen: [], reads: { front: 0, windows: 0 } });
  });

  it("reads no window list unless asked (the unpackaged checks')", async () => {
    vi.useFakeTimers();
    const readWindows = vi.fn(async () => [productNames.check]);
    const watcher = screenWatcher(["Electron"], { windowsOnScreen: false, every: 100, readFront: () => "Code", readWindows });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(watcher.stop().reads.windows).toBe(0);
    expect(readWindows).not.toHaveBeenCalled();
  });
});
