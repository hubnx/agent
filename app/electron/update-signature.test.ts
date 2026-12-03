// Every update file signed with hubnx Agent's own key, checked before it installs (step 6's review, P3).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadSignedRight, makeUpdateKeys, publicKeyOf, signatureAddress, signUpdateFile, verifyUpdateFile } from "./update-signature.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("update files' signatures", () => {
  it("verifies a file signed with the key, and refuses one changed after, or signed with another key", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-signature-"));
    const file = path.join(folder, "hubnx-agent-0.2.0-win-x64.exe");
    await writeFile(file, "the installer");
    const keys = makeUpdateKeys();
    expect(publicKeyOf(keys.privateKey)).toBe(keys.publicKey);
    await signUpdateFile(file, keys.privateKey, "0.2.0");
    const signature = await readFile(`${file}.sig`, "utf8");
    const as = { fileName: "hubnx-agent-0.2.0-win-x64.exe", version: "0.2.0" };
    expect(await verifyUpdateFile(file, signature, keys.publicKey, as)).toBe(true);
    expect(await verifyUpdateFile(file, signature, makeUpdateKeys().publicKey, as)).toBe(false);
    await writeFile(file, "an installer someone changed");
    expect(await verifyUpdateFile(file, signature, keys.publicKey, as)).toBe(false);
    expect(await verifyUpdateFile(file, "not base64 at all!", keys.publicKey, as)).toBe(false);
  });

  it("release M5: a genuine older installer republished as a newer version is refused", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-signature-"));
    const file = path.join(folder, "hubnx-agent-0.1.0-win-x64.exe");
    await writeFile(file, "the 0.1.0 installer");
    const keys = makeUpdateKeys();
    await signUpdateFile(file, keys.privateKey, "0.1.0");
    const signature = await readFile(`${file}.sig`, "utf8");
    expect(await verifyUpdateFile(file, signature, keys.publicKey, { fileName: "hubnx-agent-0.1.0-win-x64.exe", version: "0.1.0" })).toBe(true);
    expect(await verifyUpdateFile(file, signature, keys.publicKey, { fileName: "hubnx-agent-9.9.9-win-x64.exe", version: "9.9.9" })).toBe(false);
    expect(await verifyUpdateFile(file, signature, keys.publicKey, { fileName: "hubnx-agent-0.1.0-win-x64.exe", version: "9.9.9" })).toBe(false);
  });

  it("finds a file's signature beside it on a check's feed, or as the release's asset on GitHub", () => {
    expect(signatureAddress("provider: generic\nurl: http://127.0.0.1:4152/\n", "0.0.3", "hubnx-agent-0.0.3-win-x64.exe")).toBe("http://127.0.0.1:4152/hubnx-agent-0.0.3-win-x64.exe.sig");
    expect(signatureAddress("owner: hubnx\nrepo: agent\nprovider: github\nreleaseType: release\n", "0.2.0", "hubnx-agent-0.2.0-linux-x64.AppImage")).toBe("https://github.com/hubnx/agent/releases/download/v0.2.0/hubnx-agent-0.2.0-linux-x64.AppImage.sig");
    expect(signatureAddress("provider: s3\n", "0.2.0", "x")).toBeNull();
  });

  it("installs a downloaded update only when its published signature is this copy's key's, never when any part is missing (P3)", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-signature-"));
    const file = path.join(folder, "hubnx-agent-0.2.0-linux-x64.AppImage");
    await writeFile(file, "the new version");
    const keys = makeUpdateKeys();
    await signUpdateFile(file, keys.privateKey, "0.2.0");
    const published = new Map([["http://127.0.0.1:4152/hubnx-agent-0.2.0-linux-x64.AppImage.sig", await readFile(`${file}.sig`, "utf8")]]);
    const given = { file, fileName: "hubnx-agent-0.2.0-linux-x64.AppImage", version: "0.2.0", publicKey: keys.publicKey, feedRecord: "provider: generic\nurl: http://127.0.0.1:4152/\n", fetchText: async (address: string) => published.get(address) ?? null };
    expect(await downloadSignedRight(given)).toBe(true);
    expect(await downloadSignedRight({ ...given, publicKey: makeUpdateKeys().publicKey })).toBe(false); // someone else's key
    expect(await downloadSignedRight({ ...given, fetchText: async () => null })).toBe(false); // no signature published
    expect(await downloadSignedRight({ ...given, publicKey: null })).toBe(false); // a copy without the key
    expect(await downloadSignedRight({ ...given, feedRecord: null })).toBe(false);
    await writeFile(file, "a version someone swapped in");
    expect(await downloadSignedRight(given)).toBe(false);
  });
});
