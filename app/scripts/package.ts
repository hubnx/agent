/**
 * Packages the app into surehand/local/release/<target>/ (cleared first), as docs/decisions/v1-step6.md › 4 says:
 * `mac` (a .dmg and the updater's .zip for each chip, one feed naming both: step 6's review, P4), `mac-arm64` or
 * `mac-x64` (one chip, for checks and measuring), `win-x64` (the per-user NSIS installer), `win-store` (the Microsoft
 * Store's MSIX, signed by the Store; electron-builder makes one only on Windows, so GitHub's Windows machine does) or
 * `linux-x64` (a .deb and an AppImage). Songbrew's packaging is the pattern. Run
 * `pnpm build` first.
 *
 * Every build has Electron's fuses set so a program running as the person can't make hubnx Agent run its code: no
 * ELECTRON_RUN_AS_NODE, --inspect or NODE_OPTIONS, the app only from its archive, the archive checked (step 6's
 * review, P1). Every update file is signed with hubnx Agent's own key (update-signature.ts, P3).
 *
 * A **check build** is its own app, "hubnx Agent Check" (its own bundle id, names and folders), marked as one in its
 * resources: only it answers a DevTools port and keeps out of the Dock and menu bar, so the proofs never touch a
 * real hubnx Agent or the screen in use (P5, P11, P16). It's signed with a key made for the run.
 *
 *   pnpm build && pnpm exec node scripts/package.ts <target> [--check] [--unsigned] [--test-identity]
 *
 * `--unsigned`: a Mac build without HubNX's Developer ID (for measuring, or a check that needs no notary).
 * `--test-identity`: the MSIX with the placeholder identity, for a test install (never uploaded: P17); without it, the
 *   MSIX carries Partner Center's.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, build, Platform } from "electron-builder";
import { feedText, RELEASE_NOTES, type ReleaseNote } from "../src/shared/release-notes.ts";
import { words } from "../src/shared/words.ts";
import { appId } from "../electron/app-id.ts";
import { makeUpdateKeys, publicKeyOf, signUpdateFile } from "../electron/update-signature.ts";
import { chromiumNoticesFile, thirdPartyLicenses } from "./third-party-licenses.ts";
import { appVersion } from "./start.ts";

const appFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const local = path.resolve(appFolder, "..", "local");

// HubNX's Developer ID in this Mac's keychain, and the team's App Store Connect key that notarizes (neither ID is a
// secret; the key file stays on the release Mac, never in git). The same Songbrew uses.
const apple = {
  identity: "HubNX, Inc. (HK389YH5KK)",
  apiKey: path.join(homedir(), ".appstoreconnect", "private_keys", "AuthKey_D7CYG6GV99.p8"),
  apiKeyId: "D7CYG6GV99",
  apiIssuer: "1406f232-2ba0-4ad9-97ea-c6181f48c887",
};

// The release's update-signing key, on the release Mac only (CONTRIBUTING.md › Traps).
const releaseSigningKey = path.join(homedir(), ".config", "surehand-release", "update-signing.pem");
// Its public half, which every installed copy carries and checks updates against: public, so it's in the repo.
const pinnedPublicKey = path.join(appFolder, "brand", "update-key.pem");

/**
 * The MSIX's identity (v1-step6.md › Decided 5). `partner_center`: Partner Center's reservation of "hubnx Agent"
 * (2026-11-20), the only one the Store takes; its package family is HubNexus.hubnxAgent_mp5mczvkr443g, and the
 * listing is https://apps.microsoft.com/detail/9N18LBL0R61Q. `test`: a placeholder for a test install, whose own
 * self-signed certificate names its publisher (the Windows workflows); never uploaded (P17).
 */
export const storeIdentities = {
  partner_center: { identityName: "HubNexus.hubnxAgent", publisher: "CN=5458573A-9726-40B7-A091-CEC1D0E2F4D0", publisherDisplayName: "Hub Nexus" },
  test: { identityName: "HubNexus.hubnxAgent.Placeholder", publisher: "CN=00000000-0000-0000-0000-000000000000", publisherDisplayName: "Hub Nexus" },
} as const;

/**
 * The MSIX's tiles, drawn from brand/icon.svg by scripts/render-icons.ts into build-resources/appx/, where
 * electron-builder looks. For any of the first four it doesn't find there it puts in its own sample picture, and the
 * Store refused 0.1.0 for exactly that (certification 10.1.1.11, "a default image", 2026-12-07). `tile`: the green
 * square edge to edge (Start's tiles, the Store's logo); `icon`: the rounded icon on clear (the app list, the taskbar).
 */
export const storeTilesFolder = path.join(appFolder, "build-resources", "appx");
const storeTiles = [
  { name: "StoreLogo", width: 50, height: 50, art: "tile" },
  { name: "Square44x44Logo", width: 44, height: 44, art: "icon" },
  { name: "Square150x150Logo", width: 150, height: 150, art: "tile" },
  { name: "Wide310x150Logo", width: 310, height: 150, art: "tile" },
  { name: "LargeTile", width: 310, height: 310, art: "tile" },
  { name: "SmallTile", width: 71, height: 71, art: "tile" },
] as const;
export type StoreTileFile = { file: string; width: number; height: number; art: "tile" | "icon" };

/** Every tile at 100, 200 and 400 % for sharp screens, and the app list's and taskbar's icon at each pixel size Windows asks for, on a plate and without. */
export function storeTileFiles(): StoreTileFile[] {
  const files: StoreTileFile[] = storeTiles.flatMap((tile) =>
    [100, 200, 400].map((scale) => ({ file: `${tile.name}.scale-${scale}.png`, width: (tile.width * scale) / 100, height: (tile.height * scale) / 100, art: tile.art })),
  );
  for (const size of [16, 24, 32, 48, 256]) {
    for (const form of ["", "_altform-unplated"]) files.push({ file: `Square44x44Logo.targetsize-${size}${form}.png`, width: size, height: size, art: "icon" });
  }
  return files;
}

const targets = {
  mac: [Platform.MAC, [Arch.arm64, Arch.x64]],
  "mac-arm64": [Platform.MAC, [Arch.arm64]],
  "mac-x64": [Platform.MAC, [Arch.x64]],
  "win-x64": [Platform.WINDOWS, [Arch.x64]],
  "win-store": [Platform.WINDOWS, [Arch.x64]],
  "linux-x64": [Platform.LINUX, [Arch.x64]],
} as const;
export type PackageTarget = keyof typeof targets;

/**
 * Each kind's app name, as macOS and Windows show it: a proof watching for its app in front looks for these names
 * (app-run.ts › screenWatcher). The update proof looked for "Surehand" while it ran "Surehand Check" (2026-11-18 to
 * 2026-11-20), so it could never see the check build in front.
 */
export const productNames = { release: words.app.name, check: `${words.app.name} Check` } as const;

/** Each kind's program on Linux: the release locks' check finds it by this name (it looked for "surehand" until 12-01). */
export const linuxProgramNames = { release: "hubnx-agent", check: "hubnx-agent-check" } as const;

export type PackageOptions = {
  /** A release, or a check build: its own app, "hubnx Agent Check", that a proof drives (see the top). */
  readonly kind: keyof typeof productNames;
  /** Mac builds signed with HubNX's Developer ID and notarized, or not (measuring; a check that needs no notary). */
  readonly macSigning: "signed" | "unsigned";
  /** package.json's unless given: the update checks build an older and a newer copy. */
  readonly version?: string;
  /** Where installed copies look for updates: GitHub's Releases of hubnx/agent unless given (a check's own server). */
  readonly feedUrl?: string;
  /** Where the packages land, cleared first: local/release/<target> unless given. */
  readonly output?: string;
  /** What each version changes, carried in the feed: release-notes.ts's unless given (a check's own). */
  readonly notes?: readonly ReleaseNote[];
  /** The update-signing key (PEM) for this build: a check's, or a throwaway for a test of a release build. Without it a check makes one, and a release uses the key on this Mac. */
  readonly signingKey?: string;
  /** The MSIX's identity: Partner Center's, or the placeholder for a test install. */
  readonly storeIdentity?: "partner_center" | "test";
};

/** The update-signing key for a build: the release's from this Mac, or a check's own. */
export function signingKeyFor(options: PackageOptions, target: PackageTarget, keyFile: string = releaseSigningKey): string | null {
  if (target === "win-store") return null; // the Store signs and updates its copy
  if (options.signingKey) return options.signingKey;
  if (options.kind === "check") return makeUpdateKeys().privateKey;
  if (!existsSync(keyFile)) throw new Error(`UPDATE_SIGNING_KEY_MISSING: ${keyFile} holds the release's key (CONTRIBUTING.md › Traps); a release can't be made without it`);
  const key = readFileSync(keyFile, "utf8");
  // Installed copies trust only the key they shipped with: a key file replaced since would sign updates none of them
  // take (step 8's review, release L3). The public key is pinned in the repo, and a different one refused here.
  if (publicKeyOf(key).trim() !== readFileSync(pinnedPublicKey, "utf8").trim()) throw new Error(`UPDATE_SIGNING_KEY_CHANGED: ${keyFile} isn't the key whose public half is app/brand/update-key.pem; installed copies would refuse its updates`);
  return key;
}

/** Builds one target's packages and returns the folder they're in. */
export async function packageApp(target: PackageTarget, options: PackageOptions): Promise<string> {
  const [platform, archs] = targets[target];
  const mac = platform === Platform.MAC;
  const signed = mac && options.macSigning === "signed";
  const check = options.kind === "check";
  const version = options.version ?? appVersion;
  // Refuses a version with no lines before anything is built (RELEASE_NOTES_MISSING).
  const releaseNotes = feedText(options.notes ?? RELEASE_NOTES, version);
  const output = options.output ?? path.join(local, "release", target);
  rmSync(output, { recursive: true, force: true }); // each run replaces its own folder: old and new never mix
  const signingKey = signingKeyFor(options, target);
  // The public half ships in the app's resources, where electron/updates.ts checks each file before it installs; a
  // check build carries its marker there too.
  const resources = path.join(local, "release-resources", `${target}-${check ? "check" : "release"}`);
  rmSync(resources, { recursive: true, force: true });
  await mkdir(resources, { recursive: true });
  if (signingKey) await writeFile(path.join(resources, "update-key.pem"), publicKeyOf(signingKey));
  // The open-source licenses, made from what this build ships (third-party-licenses.ts), and Chromium's notices beside
  // them, for Help › Open-source licenses (MIT, BSD, ISC and Apache ask for their notices to travel with every copy).
  await writeFile(path.join(resources, "THIRD_PARTY_LICENSES.txt"), thirdPartyLicenses());
  await copyFile(chromiumNoticesFile(), path.join(resources, "LICENSES.chromium.html"));
  if (check) await writeFile(path.join(resources, "check-build"), "A check build: it answers a DevTools port and keeps out of the Dock and menu bar (app/scripts/package.ts).\n");
  if (signed) Object.assign(process.env, { APPLE_API_KEY: apple.apiKey, APPLE_API_KEY_ID: apple.apiKeyId, APPLE_API_ISSUER: apple.apiIssuer });
  // One name per chip: a `mac` build makes both in one go, and one feed naming both (P4).
  const download = `hubnx-agent-${version}-${target === "mac" ? "mac-${arch}" : target}.\${ext}`;
  // The sandbox runtime's helpers for this system alone: Windows' srt-win, Linux's seccomp, neither on a Mac (P19).
  const sandboxVendor = "node_modules/@anthropic-ai/sandbox-runtime/vendor";
  const notHere = (folders: readonly string[]) => folders.map((folder) => `!${sandboxVendor}/${folder}/**`);
  // Windows' sandbox (MXC) only in Windows' package, and of its 118 MB only the one library ProcessContainer loads
  // (mxc_ffi.dll, 8 MB): the rest is other backends, other chips, and node-pty for a terminal mode never used
  // (docs/decisions/v1-step7.md). If node-pty is ever packed, it brings microsoft/terminal's conpty.dll and
  // OpenConsole.exe with no license file, which the license list can't find: add that MIT notice in licenses-at-source/.
  const mxc = "node_modules/@microsoft/mxc-sdk";
  const noWindowsSandbox = [`!${mxc}/**`, "!node_modules/koffi/**", "!node_modules/@koromix/**", "!node_modules/node-pty/**"];
  const windowsSandboxOnly = [`!${mxc}/bin/arm64/**`, `!${mxc}/bin/x64/{wxc-*,lxc-*,libmxc*,wslc*,unix-*,mxc-*}`, `!${mxc}/bin/x64/dotnet/**`, `!${mxc}/bin/x64/_manifest/**`, "!node_modules/@koromix/koffi-{darwin,linux,freebsd,openbsd,android}-*/**", "!node_modules/@koromix/koffi-win32-{arm64,ia32}/**", "!node_modules/node-pty/**"];
  await build({
    projectDir: appFolder,
    publish: "never", // a release is its own step (step 8)
    targets: platform.createTarget(target === "win-store" ? "appx" : null, ...archs),
    config: {
      appId: check ? `${appId}.check` : appId,
      productName: productNames[options.kind],
      copyright: "HubNX, Inc.",
      // The packaged app's own name: the updater's cache and Windows' install folder are named after it (the
      // workspace's "@surehand/app" had made them "@surehandapp").
      extraMetadata: { name: check ? "hubnx-agent-check" : "hubnx-agent", version, homepage: "https://agent.hubnx.com", desktopName: check ? "hubnx-agent-check.desktop" : "hubnx-agent.desktop" },
      directories: { output, buildResources: "build-resources" },
      icon: "brand/icon-512.png",
      // The built app and the brand's pictures (electron/paths.ts › built.brand); the sandbox runtime and the updater
      // come as packages, the rest is bundled into dist by vite.
      files: ["dist/**", "brand/**", "package.json"],
      extraResources: [{ from: resources, to: ".", filter: ["**/*"] }],
      // Nothing is compiled for the target: koffi's module comes prebuilt, and node-pty (MXC's terminal mode, never used
      // or shipped) can't be built across systems, which stopped Windows' and Linux's packages on this Mac (step 7's
      // review, K1).
      npmRebuild: false,
      // The sandbox runtime runs programs of its own: never inside asar.
      asarUnpack: ["node_modules/@anthropic-ai/sandbox-runtime/**", `${mxc}/bin/**`, "node_modules/@koromix/**"],
      electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, enableCookieEncryption: false, loadBrowserProcessSpecificV8Snapshot: false },
      mac: {
        target: ["dmg", "zip"], // the zip is what the Mac's updater reads
        artifactName: download,
        category: "public.app-category.productivity",
        identity: signed ? apple.identity : null,
        // Notarizing needs the hardened runtime. Its entitlements are V8's JIT alone: electron-builder's own add
        // library validation off, which let another program's library load into the signed app (P1).
        hardenedRuntime: true,
        entitlements: "build-resources/entitlements.mac.plist",
        entitlementsInherit: "build-resources/entitlements.mac.plist",
        notarize: signed,
        files: [...notHere(["srt-win", "seccomp"]), ...noWindowsSandbox],
      },
      // Out of the updates' feed: stapled after it's written, it would be listed at its size before (Songbrew's review).
      dmg: { sign: signed, writeUpdateInfo: false },
      // Windows uses MXC: sandbox-runtime's own Windows helpers (srt-win) are left out too (step 7's review, K8).
      win: { target: target === "win-store" ? "appx" : "nsis", files: [...notHere(["seccomp", "srt-win"]), ...windowsSandboxOnly] },
      nsis: { oneClick: true, perMachine: false, artifactName: download },
      // The Store's copy updates through the Store, so it never runs the updater (electron/updates.ts › process.windowsStore).
      // Its tiles come from build-resources/appx/ (storeTileFiles), drawn edge to edge, so no plate color shows.
      appx: { ...storeIdentities[options.storeIdentity ?? "partner_center"], applicationId: "hubnxAgent", displayName: "hubnx Agent", languages: ["en-US"], backgroundColor: "transparent", artifactName: download },
      linux: {
        target: ["deb", "AppImage"],
        category: "Utility",
        executableName: linuxProgramNames[options.kind],
        syncDesktopName: true,
        maintainer: "Hub Nexus <agent@hubnx.com>",
        synopsis: "A personal AI agent that asks first",
        description: "hubnx Agent works through your own chat apps, remembers you and acts for you. It asks before it sends an email, adds a skill or sets up a schedule.",
        files: [...notHere(["srt-win"]), ...noWindowsSandbox],
      },
      appImage: { artifactName: download },
      // The AppImage project's static runtime: it opens without libfuse2, which Ubuntu 22.04 and later don't install.
      toolsets: { appimage: "1.0.3" },
      // Electron's own list and Songbrew's two additions (ALSA's real library named first: given the old name alone,
      // apt took OSS's stand-in and the app couldn't start), then the sandbox's: bubblewrap, socat and ripgrep, so a
      // .deb's commands run sandboxed from the first (sandbox-runtime's README › Linux requires). electron-builder's
      // AppArmor profile, which the .deb installs, lets the app (and the bubblewrap it starts) make user namespaces on
      // Ubuntu 24.04.
      deb: {
        artifactName: download,
        depends: ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0", "libasound2t64 | libasound2", "libgbm1", "bubblewrap", "socat", "ripgrep"],
      },
      // electron-updater's feed (latest-mac.yml, latest.yml, latest-linux.yml), and the copy's own record of where it is.
      publish: options.feedUrl ? { provider: "generic", url: options.feedUrl } : { provider: "github", owner: "hubnx", repo: "agent", releaseType: "release" },
      releaseInfo: { releaseNotes },
    },
  });
  // electron-builder notarizes the app inside; the disk images people download are notarized too, and Apple's ticket
  // stapled to each, so macOS can check them offline.
  if (signed) {
    for (const image of readdirSync(output).filter((name) => name.endsWith(".dmg"))) {
      execFileSync("xcrun", ["notarytool", "submit", path.join(output, image), "--key", apple.apiKey, "--key-id", apple.apiKeyId, "--issuer", apple.apiIssuer, "--wait"], { stdio: "inherit" });
      execFileSync("xcrun", ["stapler", "staple", path.join(output, image)], { stdio: "inherit" });
    }
  }
  // Each file an installed copy may download, signed: published beside it (the release step uploads the .sig files).
  if (signingKey) for (const name of readdirSync(output).filter((each) => /\.(exe|AppImage|deb|zip|dmg)$/.test(each))) await signUpdateFile(path.join(output, name), signingKey, version);
  return output;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] as PackageTarget;
  if (!Object.hasOwn(targets, target)) throw new Error(`node scripts/package.ts ${Object.keys(targets).join(" | ")} [--check] [--unsigned] [--test-identity]`);
  const flags = new Set(process.argv.slice(3));
  console.log(`Packaged: ${await packageApp(target, { kind: flags.has("--check") ? "check" : "release", macSigning: flags.has("--unsigned") ? "unsigned" : "signed", ...(flags.has("--test-identity") ? { storeIdentity: "test" as const } : {}) })}`);
}
