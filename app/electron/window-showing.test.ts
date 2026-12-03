// Checks never take the screen, and a person's copy shows its window as it always has (2026-11-20: the check build's
// window was shown behind, which macOS may draw above the person's windows).
import { describe, expect, it } from "vitest";
import { windowShowing } from "./window-showing.ts";

describe("how the window shows", () => {
  it("never shows in a check, the check build's reopenings after an update included (no --background there)", () => {
    for (const startInBackground of [true, false]) for (const firstShow of [true, false]) expect(windowShowing({ check: true, startInBackground, firstShow })).toBe("hidden");
  });

  it("shows in front for a person's ordinary start, and whenever the person opens it again", () => {
    expect(windowShowing({ check: false, startInBackground: false, firstShow: true })).toBe("in_front");
    expect(windowShowing({ check: false, startInBackground: false, firstShow: false })).toBe("in_front");
  });

  it("shows behind on a login start's first showing only; opened again later, it comes in front", () => {
    expect(windowShowing({ check: false, startInBackground: true, firstShow: true })).toBe("behind");
    expect(windowShowing({ check: false, startInBackground: true, firstShow: false })).toBe("in_front");
  });
});
