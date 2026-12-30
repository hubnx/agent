// What a release carries and its staged rollout (docs/decisions/v1-step8.md › 2).
import { describe, expect, it } from "vitest";
import { releaseCommand, releaseFile, withoutMap, withStaging } from "./release-files.ts";

describe("a release", () => {
  it("carries the downloads, the updater's files, each signature and the feeds, never electron-builder's own files or its maps", () => {
    for (const name of ["hubnx-agent-0.1.0-mac-arm64.dmg", "hubnx-agent-0.1.0-mac-arm64.zip", "hubnx-agent-0.1.0-mac-arm64.zip.sig", "hubnx-agent-0.1.0-win-x64.exe", "hubnx-agent-0.1.0-linux-x64.deb", "hubnx-agent-0.1.0-linux-x64.AppImage", "latest.yml", "latest-mac.yml", "latest-linux.yml"]) expect(releaseFile(name), name).toBe(true);
    for (const name of ["builder-debug.yml", "builder-effective-config.yaml", "mac-arm64", "win-unpacked", "hubnx-agent-0.1.0-mac-arm64.zip.blockmap", "hubnx-agent-0.1.0-win-x64.exe.blockmap"]) expect(releaseFile(name), name).toBe(false);
  });

  it("doesn't say in a feed how long the map inside the AppImage is", () => {
    const [before, map, after] = ["version: 0.3.1\nfiles:\n  - url: hubnx-agent-0.3.1-linux-x64.AppImage\n    size: 3\n", "    blockMapSize: 2\n", "  - url: hubnx-agent-0.3.1-linux-x64.deb\n    size: 4\npath: hubnx-agent-0.3.1-linux-x64.AppImage\n"];
    expect(withoutMap(before + map + after)).toBe(before + after);
    expect(withoutMap(before + after)).toBe(before + after);
  });

  it("offers a version to a share of copies, raised over days, and to all at 100", () => {
    const feed = "version: 0.1.1\nfiles:\n  - url: hubnx-agent-0.1.1-win-x64.exe\npath: hubnx-agent-0.1.1-win-x64.exe\n";
    expect(withStaging(feed, 10)).toBe(`${feed}stagingPercentage: 10\n`);
    expect(withStaging(withStaging(feed, 10), 50)).toBe(`${feed}stagingPercentage: 50\n`);
    expect(withStaging(withStaging(feed, 10), 100)).toBe(feed);
    expect(() => withStaging(feed, 0)).toThrow("STAGING_PERCENT");
  });
});

// Step 8's fresh review, release M4, M6, M7: what a run of release.ts is asked, read strictly before anything's built.
describe("step 8's review: release.ts's commands", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("release M4: a mistyped share is refused, never read as 100%", () => {
    for (const argv of [["build", "--staging=10"], ["build", "--stage", "10"], ["build", "--staging", "0"], ["build", "--staging", "101"], ["build", "--staging", "ten"], ["build", "--staging"]]) {
      expect(() => releaseCommand(argv, "0.1.1"), argv.join(" ")).toThrow(/RELEASE_(FLAG|STAGING)/);
    }
    expect(releaseCommand(["build", "--staging", "10"], "0.1.1")).toEqual({ command: "build", staging: 10 });
  });

  it("release M4: only the first release goes to all by default; any later one names its share", () => {
    expect(releaseCommand(["build"], "0.1.0")).toEqual({ command: "build", staging: 100 });
    expect(releaseCommand(["build"], "0.0.1")).toEqual({ command: "build", staging: 100 });
    expect(() => releaseCommand(["build"], "0.1.1")).toThrow("RELEASE_STAGING");
  });

  it("release M6, M7: a draft names its repository and full commit; a share is raised without building", () => {
    expect(releaseCommand(["draft", "--repo", "hubnx/agent", "--target", commit], "0.1.0")).toEqual({ command: "draft", repo: "hubnx/agent", target: commit });
    expect(() => releaseCommand(["draft", "--repo", "hubnx/agent"], "0.1.0")).toThrow("RELEASE_TARGET");
    expect(() => releaseCommand(["draft", "--repo", "hubnx/agent", "--target", "HEAD"], "0.1.0")).toThrow("RELEASE_TARGET");
    expect(releaseCommand(["stage", "--staging", "50", "--repo", "hubnx/agent"], "0.1.1")).toEqual({ command: "stage", staging: 50, repo: "hubnx/agent" });
    expect(() => releaseCommand(["stage", "--staging", "50", "--repo", "hubnx/agent", "--target", commit], "0.1.1")).toThrow("RELEASE_FLAG");
    expect(() => releaseCommand([], "0.1.0")).toThrow("RELEASE_COMMAND");
  });
});
