/**
 * Releases a version (docs/decisions/v1-step8.md › 2), in three steps:
 * - `build [--staging <percent>]`, from a clean tree: the app built here, then every system's packages on this Mac
 *   (package.ts): both Mac chips with one feed, signed and notarized; the Windows installer; Linux's .deb and AppImage;
 *   each update file signed with the release key, bound to its name and version. The share is written into each feed
 *   (the first release, 0.1.0, goes to all; any later one names its share). All gathered into
 *   surehand/local/release/v<version>/files/, the run's log beside it; an earlier run's folder is kept, moved aside.
 * - `draft --repo <owner/name> --target <commit>`: a draft GitHub release of those files, tagged v<version> at that
 *   commit, in that repository: on launch morning the fresh public repo's first commit (step 8's review, release M6).
 *   Published by hand; installed copies read the feeds from the published release only.
 * - `stage --staging <percent> --repo <owner/name>`: a published release's share raised, its feeds rewritten and
 *   uploaded again, nothing rebuilt (release M7).
 * The Store's package is made on GitHub's Windows machine (store-package.yml in the public repository, onto a draft
 * release) and goes to Partner Center by hand.
 *
 *   pnpm exec node scripts/release.ts build [--staging <percent>]
 */
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_NOTES, feedText } from "../src/shared/release-notes.ts";
import { packageApp, type PackageTarget } from "./package.ts";
import { releaseCommand, releaseFile, withoutMap, withStaging } from "./release-files.ts";
import { appVersion } from "./start.ts";

const appFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(appFolder, "..");
const version = appVersion;
// Read before anything else: a mistyped flag is refused here, never after a 16-minute signed build (release M4).
const asked = releaseCommand(process.argv.slice(2), version);
const notes = feedText(RELEASE_NOTES, version); // RELEASE_NOTES_MISSING before anything is built
const folder = path.join(repo, "local", "release", `v${version}`);
const files = path.join(folder, "files");

const said: string[] = [];
const say = (line: string) => {
  console.log(line);
  said.push(`${new Date().toISOString()} ${line}`);
};
const feeds = () => readdirSync(files).filter((name) => name.endsWith(".yml"));

if (asked.command === "build") {
  // A release is exactly a commit: nothing changed and unsaved goes into it, and the app is built from it here, never
  // taken from an earlier build's dist/ (release M3).
  const changed = execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).trim();
  if (changed !== "") throw new Error(`RELEASE_TREE_NOT_CLEAN: commit or set aside first:\n${changed}`);
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  // An earlier run's files and log are kept, moved aside with their time: they may be what's published (release M7).
  if (existsSync(folder)) renameSync(folder, `${folder}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(files, { recursive: true });
  try {
    say(`hubnx Agent ${version} from ${commit}, staging ${asked.staging}%`);
    // Through a shell, as every script calls pnpm: on Windows it's pnpm.cmd, which Node runs only through one.
    execSync("pnpm install --frozen-lockfile", { cwd: repo, stdio: "inherit" });
    execSync("pnpm build", { cwd: appFolder, stdio: "inherit" });
    for (const target of ["mac", "win-x64", "linux-x64"] as const satisfies readonly PackageTarget[]) {
      say(`packaging ${target}`);
      const built = await packageApp(target, { kind: "release", macSigning: "signed", output: path.join(folder, target) });
      for (const name of readdirSync(built).filter(releaseFile)) copyFileSync(path.join(built, name), path.join(files, name));
    }
    // The feeds aren't signed (each file is, by its .sig), so the share can be written after packaging.
    for (const feed of feeds()) writeFileSync(path.join(files, feed), withStaging(withoutMap(readFileSync(path.join(files, feed), "utf8")), asked.staging));
    const gathered = readdirSync(files).sort();
    say(`${gathered.length} files, staging ${asked.staging}%: ${gathered.join(", ")}`);
  } finally {
    writeFileSync(path.join(folder, "release.log"), `${said.join("\n")}\n`);
  }
} else {
  if (!existsSync(files)) throw new Error(`RELEASE_NOT_BUILT: ${files} doesn't exist: build ${version} first`);
  const log = (line: string) => {
    say(line);
    writeFileSync(path.join(folder, "release.log"), `${readFileSync(path.join(folder, "release.log"), "utf8")}${said.at(-1)}\n`);
  };
  if (asked.command === "draft") {
    const gathered = readdirSync(files).sort();
    execFileSync("gh", ["release", "create", `v${version}`, "--repo", asked.repo, "--draft", "--target", asked.target, "--title", `hubnx Agent ${version}`, "--notes", notes, ...gathered.map((name) => path.join(files, name))], { stdio: "inherit" });
    log(`draft release v${version} made on ${asked.repo} at ${asked.target}: publish it by hand`);
  } else {
    for (const feed of feeds()) writeFileSync(path.join(files, feed), withStaging(readFileSync(path.join(files, feed), "utf8"), asked.staging));
    execFileSync("gh", ["release", "upload", `v${version}`, "--repo", asked.repo, "--clobber", ...feeds().map((name) => path.join(files, name))], { stdio: "inherit" });
    log(`v${version} on ${asked.repo} now offered to ${asked.staging}% of copies`);
  }
}
