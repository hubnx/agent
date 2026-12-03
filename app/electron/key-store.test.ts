// The app's keys (key-store.ts): kept encrypted, read back whole, never stored in the clear, and refused, said why,
// where the system's protection is missing (Linux with no secret service: docs/decisions/v1-app.md › 5).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyStore, type KeyCipher, type KeyStoreState } from "./key-store.ts";
import { runOnlyCipher } from "./run-only-cipher.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "surehand-keys-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** A stand-in for the system's encryption: reversible, and plainly not the text. */
const cipher = (state: KeyStoreState = { kind: "ready", note: null }): KeyCipher => ({
  state: () => state,
  encrypt: async (text) => Buffer.from([...Buffer.from(text, "utf8")].map((byte) => byte ^ 0x5a)),
  decrypt: async (data) => ({ text: Buffer.from([...data].map((byte) => byte ^ 0x5a)).toString("utf8"), stale: false }),
});

describe("the app's keys", () => {
  it("keeps a key encrypted and reads it back whole; the file never holds it in the clear", async () => {
    const file = path.join(folder, "app", "keys.json");
    const keys = keyStore(file, cipher());
    await Promise.all([keys.set("model-key-openai", "sk-proj-SECRET-123"), keys.set("model-key-anthropic", "sk-ant-OTHER-456")]);
    expect(await keys.get("model-key-openai")).toBe("sk-proj-SECRET-123");
    expect(await keys.get("model-key-anthropic")).toBe("sk-ant-OTHER-456");
    expect(await keys.has("model-key-openai")).toBe(true);
    const written = await readFile(file, "utf8");
    expect(written).not.toContain("SECRET");
    expect(written).not.toContain("OTHER");
    await keys.remove("model-key-openai");
    expect(await keys.get("model-key-openai")).toBeNull();
    expect(await keys.has("model-key-anthropic")).toBe(true);
  });

  it("refuses to keep or read a key where the system can't protect it, saying why", async () => {
    const keys = keyStore(path.join(folder, "keys.json"), cipher({ kind: "refused", reason: "There's no secret service running" }));
    await expect(keys.set("model-key-openai", "sk-proj-1")).rejects.toThrow("There's no secret service running");
    expect(await keys.get("model-key-openai")).toBeNull();
  });

  it("for a check, keeps keys for this run only: unreadable after the app quits, so never leaked", async () => {
    const file = path.join(folder, "keys.json");
    await keyStore(file, runOnlyCipher()).set("chatgpt-sign-in", "at-SECRET");
    expect(await keyStore(file, runOnlyCipher()).get("chatgpt-sign-in").catch(() => "unreadable")).toBe("unreadable");
    expect(await readFile(file, "utf8")).not.toContain("SECRET");
  });
});
