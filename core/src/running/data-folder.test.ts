// Where hubnx Agent keeps its data on each system (docs/decisions/v1-step6.md › Also fixed): Windows' own %APPDATA%, never
// Linux's ~/.local/share, which it had been there.
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultDataFolder } from "./settings.ts";

describe("the data folder", () => {
  it("is the system's own place for an app's files on each system, or the one a run names", () => {
    expect(defaultDataFolder({}, "darwin")).toBe(join(homedir(), "Library", "Application Support", "hubnx Agent"));
    expect(defaultDataFolder({ APPDATA: "C:\\Users\\sam\\AppData\\Roaming" }, "win32")).toBe(join("C:\\Users\\sam\\AppData\\Roaming", "hubnx Agent"));
    expect(defaultDataFolder({}, "linux")).toBe(join(homedir(), ".local", "share", "hubnx-agent"));
    expect(defaultDataFolder({ XDG_DATA_HOME: "/data" }, "linux")).toBe(join("/data", "hubnx-agent"));
    expect(defaultDataFolder({ SUREHAND_DATA: "/elsewhere" }, "win32")).toBe("/elsewhere");
  });

  it("is a check build's own, never a real hubnx Agent's on the same computer (step 6's review, P16)", () => {
    expect(defaultDataFolder({}, "darwin", "check_build")).toBe(join(homedir(), "Library", "Application Support", "hubnx Agent Check"));
    expect(defaultDataFolder({ APPDATA: "C:\\Users\\sam\\AppData\\Roaming" }, "win32", "check_build")).toBe(join("C:\\Users\\sam\\AppData\\Roaming", "hubnx Agent Check"));
    expect(defaultDataFolder({}, "linux", "check_build")).toBe(join(homedir(), ".local", "share", "hubnx-agent-check"));
  });
});
