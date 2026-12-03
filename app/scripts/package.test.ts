// What packaging refuses (step 6's review): a release whose update files couldn't be signed (P3); and the Store's
// identity, Partner Center's for anything uploaded, the placeholder only for a test install (P17).
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { signingKeyFor, storeIdentities } from "./package.ts";
import { publicKeyOf } from "../electron/update-signature.ts";

describe("packaging's refusals", () => {
  it("gives the Store's copy Partner Center's identity, as reserved for hubnx Agent; the placeholder is a test install's alone (P17)", () => {
    expect(storeIdentities.partner_center).toEqual({ identityName: "HubNexus.hubnxAgent", publisher: "CN=5458573A-9726-40B7-A091-CEC1D0E2F4D0", publisherDisplayName: "Hub Nexus" });
    expect(storeIdentities.test.identityName).not.toBe(storeIdentities.partner_center.identityName);
    expect(storeIdentities.test.publisher).not.toBe(storeIdentities.partner_center.publisher);
  });

  it("refuses a release without the release's key; a check gets a key of its own, the Store's copy none (P3)", () => {
    const nowhere = path.join(tmpdir(), "surehand-no-key-here", "update-signing.pem");
    expect(() => signingKeyFor({ kind: "release", macSigning: "unsigned" }, "linux-x64", nowhere)).toThrow("UPDATE_SIGNING_KEY_MISSING");
    const checkKey = signingKeyFor({ kind: "check", macSigning: "unsigned" }, "linux-x64", nowhere);
    expect(checkKey && publicKeyOf(checkKey)).toContain("BEGIN PUBLIC KEY");
    expect(signingKeyFor({ kind: "release", macSigning: "unsigned" }, "win-store", nowhere)).toBeNull();
  });

  it("release L3: refuses a key file whose public half isn't the one pinned in the repo, which installed copies trust", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { makeUpdateKeys } = await import("../electron/update-signature.ts");
    const folder = await mkdtemp(path.join(tmpdir(), "surehand-key-"));
    try {
      const replaced = path.join(folder, "update-signing.pem");
      await writeFile(replaced, makeUpdateKeys().privateKey);
      expect(() => signingKeyFor({ kind: "release", macSigning: "unsigned" }, "linux-x64", replaced)).toThrow("UPDATE_SIGNING_KEY_CHANGED");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("packaging on Windows", () => {
  it("every script calls pnpm through a shell: on Windows it's pnpm.cmd, which Node won't start directly (12-01's Windows and Store runs stopped on spawnSync pnpm ENOENT)", () => {
    const repo = path.resolve(import.meta.dirname, "..", "..");
    const scripts = ["app/scripts", "scripts"].flatMap((folder) =>
      readdirSync(path.join(repo, folder)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((name) => path.join(folder, name)));
    const direct = scripts.filter((file) => /\b(execFileSync|execFile|spawnSync|spawn)\(\s*["'`](pnpm|npm|npx)["'`]/.test(readFileSync(path.join(repo, file), "utf8")));
    expect(direct).toEqual([]);
  });
});
