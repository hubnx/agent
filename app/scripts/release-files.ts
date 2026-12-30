// What a release carries, apart from the release itself so a test can read it (scripts/release.ts): each system's
// downloads and the updater's files, each update file's signature, and the feeds that tell installed copies of it;
// and the staged rollout's share written into a feed (docs/decisions/v1-step8.md › 2).

/**
 * The files a package folder holds that go into the release: never electron-builder's own working files, nor its maps of
 * a file's blocks. Copies up to 0.3.0 ask for a version's map to download only the blocks that changed, which can spoil a
 * file when it fails halfway (electron/updates.ts). Without a map they download the version whole, before opening a file.
 */
export function releaseFile(name: string): boolean {
  return /\.(dmg|zip|exe|deb|AppImage|sig)$/.test(name) || /^latest(-mac|-linux)?\.yml$/.test(name);
}

/** A feed without the size of the map an AppImage carries inside it, by which Linux's copies up to 0.3.0 do the same. */
export function withoutMap(feed: string): string {
  return feed.split("\n").filter((line) => !/^ +blockMapSize:/.test(line)).join("\n");
}

/**
 * A feed with the share of copies offered this version (electron-updater's `stagingPercentage`): each copy draws a
 * number once and takes the update when it's under the share, so raising the share over days reaches everyone.
 */
export function withStaging(feed: string, percent: number): string {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error(`STAGING_PERCENT: ${percent} isn't a whole number from 1 to 100`);
  const without = feed.split("\n").filter((line) => !line.startsWith("stagingPercentage:")).join("\n").replace(/\n*$/, "\n");
  return percent === 100 ? without : `${without}stagingPercentage: ${percent}\n`;
}

/** What a run of release.ts is asked to do, its flags read strictly: a mistyped one is refused before anything is built. */
export type ReleaseCommand =
  | { readonly command: "build"; readonly staging: number }
  | { readonly command: "draft"; readonly repo: string; readonly target: string }
  | { readonly command: "stage"; readonly staging: number; readonly repo: string };

/**
 * Reads release.ts's arguments (step 8's review, release M4): `--staging=10` or `--stage 10` had silently meant 100%,
 * found only after a 16-minute signed build. Every flag is known or refused; a share is a whole number from 1 to 100;
 * after the first public release (0.1.0) a build names its share, since 100% is the first release's alone.
 */
export function releaseCommand(argv: readonly string[], version: string): ReleaseCommand {
  const [command, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index]!;
    const value = rest[index + 1];
    if (!["--staging", "--repo", "--target"].includes(name) || value === undefined || value.startsWith("--")) throw new Error(`RELEASE_FLAG: "${name}" isn't one of --staging <percent>, --repo <owner/name>, --target <commit>, with its value`);
    flags.set(name, value);
  }
  const staging = (given: string | undefined) => {
    const percent = Number(given);
    if (given === undefined || !/^\d+$/.test(given) || percent < 1 || percent > 100) throw new Error(`RELEASE_STAGING: --staging takes a whole number from 1 to 100, not "${given ?? ""}"`);
    return percent;
  };
  const repo = () => {
    const given = flags.get("--repo");
    if (!given || !/^[\w.-]+\/[\w.-]+$/.test(given)) throw new Error("RELEASE_REPO: --repo <owner/name> says which repository the release is in");
    return given;
  };
  const allowed = (names: readonly string[]) => {
    for (const name of flags.keys()) if (!names.includes(name)) throw new Error(`RELEASE_FLAG: ${name} isn't used by "${command}"`);
  };
  if (command === "build") {
    allowed(["--staging"]);
    const first = /^0\.(0\.\d+|1\.0)$/.test(version);
    if (!flags.has("--staging") && !first) throw new Error(`RELEASE_STAGING: ${version} comes after the first release: name its share with --staging <percent>`);
    return { command, staging: flags.has("--staging") ? staging(flags.get("--staging")) : 100 };
  }
  if (command === "draft") {
    allowed(["--repo", "--target"]);
    const target = flags.get("--target");
    if (!target || !/^[0-9a-f]{40}$/.test(target)) throw new Error("RELEASE_TARGET: --target <commit> is the full commit the release is tagged at, in that repository");
    return { command, repo: repo(), target };
  }
  if (command === "stage") {
    allowed(["--staging", "--repo"]);
    return { command, staging: staging(flags.get("--staging")), repo: repo() };
  }
  throw new Error(`RELEASE_COMMAND: "${command ?? ""}" isn't build, draft or stage`);
}
