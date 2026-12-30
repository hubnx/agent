// An update is fetched whole, and from the moment a version's file is here no other is fetched (updates.ts), in
// electron-updater's own updaters for Windows and the AppImage: their reading of the feed, their download and the folder a
// file waits in. Only the release, the signature's address and the system are stood in for.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withoutMap } from "../scripts/release-files.ts";
import { makeUpdateKeys, signUpdateFile } from "./update-signature.ts";

const system = vi.hoisted(() => ({ updater: null as unknown, folder: "", squirrel: null as EventEmitter | null }));
vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.3.0", getPath: () => `${system.folder}/a/b/c` },
  autoUpdater: { on: (event: string, heard: () => void) => system.squirrel?.on(event, heard) },
}));
vi.mock("electron-updater", () => ({ default: { get autoUpdater() { return system.updater; } } }));

type Updater = EventEmitter & {
  httpExecutor: { request(): Promise<string>; download(url: URL, to: string): Promise<void>; downloadToBuffer(url: URL): Promise<Buffer>; createRequest(): never };
  logger: null;
  disableDifferentialDownload: boolean;
  installerPath: string | null;
  checkForUpdates(): Promise<unknown>;
};
const updaters = createRequire(import.meta.url)("electron-updater") as Record<"AppImageUpdater" | "NsisUpdater", new (feed: null, app: object) => Updater>;

const [ours, newer] = ["0.3.1", "0.3.2"];
const bytesOf = (version: string) => `the installer of ${version}`;
const keys = makeUpdateKeys();
const own = { platform: process.platform, resources: process.resourcesPath };
const as = (platform: NodeJS.Platform, resourcesPath: string | undefined) => {
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "resourcesPath", { value: resourcesPath, configurable: true, writable: true });
};
/** How the release answers for a file's signature: with it, with an error, or with a connection that ends in the middle. */
type Signature = "there" | "refused" | "cut off";
/** A promise, and the call that ends it. */
const gate = () => {
  let open = () => {};
  return { opened: new Promise<void>((resolve) => { open = resolve; }), open: () => open() };
};
/** Time for a download to begin, which it does a moment after its check. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 60));

let folder: string;
beforeEach(() => {
  folder = system.folder = mkdtempSync(path.join(tmpdir(), "surehand-updates-"));
  vi.stubEnv("APPIMAGE", path.join(folder, "hubnx-agent-0.3.0-linux-x64.AppImage"));
  vi.stubEnv("APPDIR", path.dirname(process.execPath));
});
afterEach(() => {
  as(own.platform, own.resources);
  system.squirrel = null;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** Starts the updates of a copy of 0.3.0 as main.ts does, on `platform`, with this updater. */
async function copyWith(updater: unknown, platform: NodeJS.Platform, beforeReady = () => Promise.resolve()) {
  as(platform, folder);
  system.updater = updater;
  vi.resetModules();
  const { startUpdates } = await import("./updates.ts");
  const news: string[] = [];
  return { news, updates: startUpdates({ skipped: () => null, beforeReady, onChange: (found) => news.push(found ? `${found.kind} ${found.version}` : "none") }) };
}

describe.each([
  ["Windows", "win32", "NsisUpdater", "differentialDownloadInstaller", (version: string) => `hubnx-agent-${version}-win-x64.exe`],
  ["an AppImage", "linux", "AppImageUpdater", "downloadDifferential", (version: string) => `hubnx-agent-${version}-linux-x64.AppImage`],
] as const)("a copy on %s", (_copy, platform, updaterName, partial, name) => {
  /** electron-updater's own, with a release that serves `release.version`; each of its answers waits for its promise. */
  async function realUpdater() {
    const release = { version: ours, fetched: [] as string[], askedForParts: [] as string[], checked: Promise.resolve(), downloaded: Promise.resolve(), signature: Promise.resolve<Signature>("there") };
    const feed = () => {
      const sha512 = createHash("sha512").update(bytesOf(release.version)).digest("base64");
      // As electron-builder writes it (the map's size for an AppImage alone), then as the release step leaves it.
      return withoutMap([`version: ${release.version}`, "files:", `  - url: ${name(release.version)}`, `    sha512: ${sha512}`, `    size: ${bytesOf(release.version).length}`, ...(platform === "linux" ? ["    blockMapSize: 2"] : []), `path: ${name(release.version)}`, `sha512: ${sha512}`, "releaseDate: '2026-12-31T14:00:00.000Z'", ""].join("\n"));
    };
    // As packaging leaves them in a copy's resources; and each version's file signed, as the release step signs it.
    writeFileSync(path.join(folder, "app-update.yml"), "provider: generic\nurl: https://example.test/\nupdaterCacheDirName: agent-updater\n");
    writeFileSync(path.join(folder, "update-key.pem"), keys.publicKey);
    for (const version of [ours, newer]) {
      writeFileSync(path.join(folder, name(version)), bytesOf(version));
      await signUpdateFile(path.join(folder, name(version)), keys.privateKey, version);
    }
    vi.stubGlobal("fetch", async (address: string) => {
      const signature = await release.signature;
      if (signature === "there") return new Response(readFileSync(path.join(folder, path.basename(new URL(address).pathname)), "utf8"));
      return signature === "refused" ? new Response("", { status: 503 }) : new Response(new ReadableStream({ start: (sent) => sent.error(new Error("cut off")) }));
    });
    const updater = new updaters[updaterName](null, {
      version: "0.3.0", name: "agent", isPackaged: true, appUpdateConfigPath: path.join(folder, "app-update.yml"), userDataPath: folder, baseCachePath: folder,
      whenReady: () => Promise.resolve(), quit: () => {}, relaunch: () => {}, onQuit: () => {},
    });
    updater.logger = null;
    updater.httpExecutor = {
      request: async () => {
        await release.checked;
        return feed();
      },
      download: async (url, to) => {
        const fetched = path.basename(url.pathname);
        release.fetched.push(fetched);
        await release.downloaded;
        writeFileSync(to, readFileSync(path.join(folder, fetched)));
      },
      // What a partial download asks for: a version's map, which a release doesn't carry, then the parts themselves.
      downloadToBuffer: (url) => {
        release.askedForParts.push(path.basename(url.pathname));
        return Promise.reject(new Error("404"));
      },
      createRequest: () => {
        release.askedForParts.push("a part");
        throw new Error("a part was asked for");
      },
    };
    return { updater, release };
  }

  it("fetches a newer version whole, and says it's ready once this one is kept", async () => {
    const { updater, release } = await realUpdater();
    const partly = vi.spyOn(updater as unknown as Record<typeof partial, () => Promise<boolean>>, partial);
    const kept = vi.fn(() => Promise.resolve());
    const { news } = await copyWith(updater, platform, kept);
    await vi.waitFor(() => expect(news).toEqual([`downloading ${ours}`, `ready ${ours}`]));
    expect(partly).toHaveBeenCalledTimes(0); // one that fails can spoil the whole download after it
    expect(release.fetched).toEqual([name(ours)]);
    expect(kept).toHaveBeenCalledOnce();
    expect(readFileSync(updater.installerPath!, "utf8")).toBe(bytesOf(ours));
  });

  it("gives a copy up to 0.3.0, which asks for the parts that changed, the whole file before it opens one", async () => {
    const { updater, release } = await realUpdater();
    const started = gate();
    release.checked = started.opened;
    const { news } = await copyWith(updater, platform);
    updater.disableDifferentialDownload = false; // as those copies leave it
    started.open();
    await vi.waitFor(() => expect(news).toEqual([`downloading ${ours}`, `ready ${ours}`]));
    expect(release.askedForParts).toEqual(platform === "win32" ? [`${name(ours)}.blockmap`] : []);
    expect(release.fetched).toEqual([name(ours)]);
  });

  it.each(["its signature is being checked", "this version is being kept", "it's ready"])("leaves the version that's here alone when a check under way names a newer one while %s", async (when) => {
    const { updater, release } = await realUpdater();
    const [downloaded, checked, signature, kept] = [gate(), gate(), gate(), gate()];
    release.downloaded = downloaded.opened;
    if (when === "its signature is being checked") release.signature = signature.opened.then(() => "there");
    const keeping = vi.fn(() => (when === "this version is being kept" ? kept.opened : Promise.resolve()));
    const { news, updates } = await copyWith(updater, platform, keeping);
    await vi.waitFor(() => expect(release.fetched).toEqual([name(ours)]));
    release.checked = checked.opened;
    const late = updater.checkForUpdates(); // the timer's next
    downloaded.open();
    await vi.waitFor(() => expect(existsSync(updater.installerPath ?? "")).toBe(true));
    if (when === "this version is being kept") await vi.waitFor(() => expect(keeping).toHaveBeenCalledOnce());
    if (when === "it's ready") await vi.waitFor(() => expect(updates.found()?.kind).toBe("ready"));
    release.version = newer;
    checked.open();
    await late;
    await aMoment();
    signature.open();
    kept.open();
    await vi.waitFor(() => expect(news).toEqual([`downloading ${ours}`, `ready ${ours}`]));
    expect(release.fetched).toEqual([name(ours)]);
    // What Restart to update puts in this copy's place, having deleted this copy first where it's an AppImage.
    expect(readFileSync(updater.installerPath!, "utf8")).toBe(bytesOf(ours));
  });

  it.each(["refused", "cut off"] as const)("asks again at the next check when a signature was %s", async (signature) => {
    using log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { updater, release } = await realUpdater();
    release.signature = Promise.resolve(signature);
    const { news } = await copyWith(updater, platform);
    await vi.waitFor(() => expect(log.mock.calls).toEqual([[`surehand_update_signature_failed version=${ours}`]]));
    expect(news).toEqual([`downloading ${ours}`]);
    release.signature = Promise.resolve("there");
    release.version = newer;
    await updater.checkForUpdates(); // the timer's next
    await vi.waitFor(() => expect(news.at(-1)).toBe(`ready ${newer}`));
    expect(readFileSync(updater.installerPath!, "utf8")).toBe(bytesOf(newer));
  });
});

it("a Mac copy keeps the version Squirrel has taken in when a check under way names a newer one", async () => {
  const updater = Object.assign(new EventEmitter(), { disableDifferentialDownload: false, checkForUpdates: () => Promise.resolve(null), downloadUpdate: vi.fn(() => Promise.resolve([])) });
  const squirrel = (system.squirrel = new EventEmitter());
  const { news } = await copyWith(updater, "darwin");
  const info = (version: string) => ({ version, files: [] });
  updater.emit("update-available", info(ours));
  updater.emit("update-downloaded", info(ours));
  squirrel.emit("update-downloaded");
  updater.emit("update-available", info(newer));
  await vi.waitFor(() => expect(news).toEqual([`downloading ${ours}`, `ready ${ours}`]));
  expect(updater.downloadUpdate).toHaveBeenCalledOnce();
  expect(updater.disableDifferentialDownload).toBe(true);
});
