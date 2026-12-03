/**
 * The open-source licenses hubnx Agent ships with, made from the shipped code's own files at build time so the list
 * can't drift from what's in the app (decided 2026-11-19: MIT, BSD, ISC and Apache require their notices to travel
 * with every copy). OpenClaw's MIT notice first (code is adapted from it), then Electron's
 * license and where Chromium's notices are, then every package the app and the core ship, as pnpm resolves them:
 * name, version, license, its copyright lines and its full text from the package's own files; then the data credits.
 * The packaged app carries it (package.ts), the site shows it at /licenses/, and the repo keeps a copy a test holds to
 * a fresh one (THIRD_PARTY_LICENSES.txt).
 *
 *   pnpm exec node scripts/third-party-licenses.ts [file]   (the repo's copy unless a file is named)
 */
import { execFileSync, execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(appFolder, "..");

type Listed = Record<string, readonly { readonly name: string; readonly versions: readonly string[]; readonly paths: readonly string[]; readonly author?: string; readonly homepage?: string }[]>;
type Shipped = { readonly name: string; readonly version: string; readonly license: string; readonly folder: string; readonly author: string; readonly homepage: string };

/** Every package the app and the core ship (production dependencies only), one entry per name and version. */
export function shippedPackages(root: string = repo): Shipped[] {
  const found = new Map<string, Shipped>();
  for (const folder of ["core", "app"]) {
    // Through a shell: on Windows pnpm is pnpm.cmd, which Node runs only through one (12-01's Windows runs stopped here).
    const listed = JSON.parse(execSync("pnpm licenses list --prod --json", { cwd: path.join(root, folder), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as Listed;
    for (const [license, entries] of Object.entries(listed)) {
      for (const entry of entries) {
        // The workspace's own packages are hubnx Agent itself, under its own license above.
        if (entry.name.startsWith("@surehand/")) continue;
        entry.versions.forEach((version, index) => {
          const key = `${entry.name}@${version}`;
          if (!found.has(key)) found.set(key, { name: entry.name, version, license, folder: entry.paths[index] ?? entry.paths[0] ?? "", author: entry.author ?? "", homepage: entry.homepage ?? "" });
        });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));
}

const licenseFileName = /^(licen[cs]e|copying|notice|third[-_]?party[-_]?(notices?|licen[cs]es?))([.\-_].*)?$/i;
/** Where a package keeps code it built in from others, with their notices beside it (node-pty's deps/winpty, koffi's vendor/). */
const bundledFolders = new Set(["vendor", "deps", "third_party", "third-party", "dist", "licenses"]);

/**
 * A package's license files, read whole: LICENSE (or its British spelling), COPYING, NOTICE, THIRD-PARTY-NOTICES and
 * their variants at its top, then those of the code it bundles, up to two folders down in `bundledFolders`, each named by
 * where it sits; a copy of a text already listed is left out. The shared builder (hubnx/web-parts cef9bda) lists notices
 * kept beside a build the same way; that is how winpty's and node-addon-api's were found (2026-11-29).
 */
export function licenseTexts(folder: string): string {
  if (!folder || !existsSync(folder)) return "";
  const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
  const own = readdirSync(folder).filter((name) => licenseFileName.test(name)).sort().map((name) => read(path.join(folder, name)));
  const seen = new Set(own);
  const bundled: string[] = [];
  const look = (inside: string, depth: number) => {
    for (const entry of readdirSync(path.join(folder, inside), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const where = path.posix.join(inside, entry.name);
      if (entry.isDirectory() && depth < 2 && entry.name !== "node_modules") look(where, depth + 1);
      else if (entry.isFile() && licenseFileName.test(entry.name)) {
        const text = read(path.join(folder, where));
        if (seen.has(text)) continue;
        seen.add(text);
        bundled.push(`Bundled in ${path.posix.dirname(where)} (${entry.name}):\n\n${text}`);
      }
    }
  };
  for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory() && bundledFolders.has(entry.name)) look(entry.name, 1);
  return [...own, ...bundled].join("\n\n");
}

/** The copyright lines a license text names; the package's author where it names none. */
export function copyrightLines(text: string, author: string): string[] {
  const lines = [...new Set(text.split("\n").map((line) => line.trim()).filter((line) => /^(copyright\b|\(c\)|©)/i.test(line) && !/^copyright (notice|holders?|owner)/i.test(line)))];
  return lines.length > 0 ? lines : author ? [`Author: ${author}`] : [];
}

const rule = "-".repeat(80);

/** A package offered under a choice of licenses, and the one hubnx Agent takes it under. */
const usedUnder: Readonly<Record<string, string>> = { "(BSD-3-Clause OR GPL-2.0)": "BSD-3-Clause", "(MIT OR EUPL-1.1+)": "MIT" };

/**
 * A notice found at a package's source, for one that ships none (the rule every Hub Nexus app's licenses follow: never
 * a guessed standard text). koffi's per-system builds carry koffi's own notice, which koffi's package ships.
 */
function noticeAtSource(name: string, root: string, packages: readonly Shipped[]): string | null {
  const kept = path.join(root, "app", "licenses-at-source", `${name.replace("/", "+")}.txt`);
  if (existsSync(kept)) return readFileSync(kept, "utf8").trim();
  const koffi = packages.find((each) => each.name === "koffi");
  if (name.startsWith("@koromix/koffi-") && koffi) return `${name} is one of koffi's per-system builds; koffi's own notice, from its package:\n\n${licenseTexts(koffi.folder)}`;
  return null;
}

/** The licenses an app sold under its own license beside AGPL-3.0 may ship (the same list every Hub Nexus app's site checks). */
const permissiveLicenses = new Set(["MIT", "MIT-0", "ISC", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "BlueOak-1.0.0", "Python-2.0", "Zlib", "Unlicense", "CC0-1.0", "CC-BY-4.0"]);

/** Whether a package's license, or the one it's taken under from a choice, is permissive. */
export function permissive(license: string): boolean {
  return permissiveLicenses.has(usedUnder[license] ?? license);
}

/**
 * Why each package that isn't permissive may still ship, by name: a written decision. None today. A GPL, AGPL, LGPL,
 * MPL or unlicensed package not named here stops the build (decided 2026-11-19, for a commercial license beside
 * AGPL-3.0). Programs the system installs (bubblewrap, socat, ripgrep on Linux, by the .deb's dependencies) aren't
 * shipped, so they're not here.
 */
export const licenseDecisions: Readonly<Record<string, string>> = {};

/**
 * Chromium's notices, LICENSES.chromium.html, which exist only in Electron's program folder. Electron 45 fetches its
 * program the first time it's loaded, not when it's installed, so a fresh install (every GitHub runner, a clone of the
 * public repo) has no dist/ yet: loading Electron here fetches it when it's missing.
 */
export function chromiumNoticesFile(root: string = repo): string {
  createRequire(path.join(root, "app", "package.json"))("electron");
  return path.join(root, "app", "node_modules", "electron", "dist", "LICENSES.chromium.html");
}

export function thirdPartyLicenses(root: string = repo): string {
  const packages = shippedPackages(root);
  const electron = path.join(root, "app", "node_modules", "electron");
  const electronVersion = (JSON.parse(readFileSync(path.join(electron, "package.json"), "utf8")) as { version: string }).version;
  const parts = [
    "hubnx Agent: open-source licenses",
    "",
    "hubnx Agent is free software under the GNU Affero General Public License, version 3 (AGPL-3.0): https://github.com/hubnx/agent.",
    "It's built on the open-source work below. This list is made from the shipped code when the app is built.",
    "",
    rule,
    "OpenClaw (parts of hubnx Agent are adapted from it) · MIT",
    rule,
    readFileSync(path.join(root, "LICENSES", "openclaw-MIT.txt"), "utf8").trim(),
    "",
    rule,
    `Electron ${electronVersion} · MIT`,
    "Chromium's and its components' notices ship with the app as LICENSES.chromium.html, and are at https://agent.hubnx.com/licenses/chromium.html.",
    rule,
    // The npm package's copy, the same text as dist/LICENSE: dist/ isn't there until Electron is first loaded.
    readFileSync(path.join(electron, "LICENSE"), "utf8").trim(),
    "",
  ];
  const refused = packages.filter((each) => !permissive(each.license) && !licenseDecisions[each.name]);
  if (refused.length > 0) throw new Error(`LICENSES_COPYLEFT_OR_UNLICENSED: no written decision for ${refused.map((each) => `${each.name}@${each.version} (${each.license || "no license"})`).join(", ")}`);
  for (const shipped of packages) {
    const own = licenseTexts(shipped.folder);
    const text = own || noticeAtSource(shipped.name, root, packages);
    // Code whose notice can't be shown doesn't ship: find it at the package's source first.
    if (!text) throw new Error(`LICENSES_NOTICE_MISSING: ${shipped.name}@${shipped.version} ships no license file; find its notice at its source (app/licenses-at-source/)`);
    parts.push(
      rule,
      `${shipped.name} ${shipped.version} · ${shipped.license}${shipped.homepage ? ` · ${shipped.homepage}` : ""}`,
      ...(usedUnder[shipped.license] ? [`Used under ${usedUnder[shipped.license]}.`] : []),
      ...copyrightLines(own, shipped.author),
      rule,
      text,
      "",
    );
  }
  parts.push(
    rule,
    "Data",
    rule,
    "The towns hubnx Agent can find a place by come from GeoNames (https://www.geonames.org/), under the Creative Commons Attribution 4.0 license (CC BY 4.0).",
    "The weather comes from MET Norway's forecasts (https://api.met.no/), under the Creative Commons Attribution 4.0 license (CC BY 4.0), credited under each answer that uses them.",
    "",
  );
  return `${parts.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(repo, "THIRD_PARTY_LICENSES.txt");
  writeFileSync(file, thirdPartyLicenses());
  console.log(`licenses in ${file}`);
}
