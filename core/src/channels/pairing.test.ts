// The pairing rule every channel shares (Telegram's link, Discord's typed code): a code is the computer's own, lives
// ten minutes, is compared in constant time, and is spent by the fifth wrong try so it can't be guessed.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkCode, looksLikeTypedCode, newPairing, pairedPerson, tryPairingCode, typedCode, typedCodeFrom, type Pairing } from "./pairing.ts";

const at = new Date("2026-12-12T10:00:00Z");
const minutes = (count: number) => new Date(at.getTime() + count * 60_000);

describe("a pairing code", () => {
  it("is long enough to be unguessable, and a typed one uses letters and digits that can't be misread", () => {
    expect(linkCode()).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(linkCode()).not.toBe(linkCode());
    for (let tries = 0; tries < 200; tries++) expect(typedCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });

  it("is read as typed: spaces, dashes and case don't matter, and ordinary words are not a code", () => {
    expect(typedCodeFrom(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(looksLikeTypedCode("ABCDEFGH")).toBe(true);
    expect(looksLikeTypedCode("hello there")).toBe(false);
    expect(looksLikeTypedCode("What's on today?")).toBe(false);
    expect(looksLikeTypedCode("ABCDEFGHJ")).toBe(false);
  });

  it("works for ten minutes, then is gone", () => {
    const pairing = newPairing("ABCDEFGH", at);
    expect(pairing.expiresAt).toBe(minutes(10).toISOString());
    expect(tryPairingCode(pairing, "ABCDEFGH", minutes(9))).toEqual({ kind: "paired" });
    expect(tryPairingCode(pairing, "ABCDEFGH", minutes(11))).toEqual({ kind: "ignored" });
    expect(tryPairingCode(null, "ABCDEFGH", at)).toEqual({ kind: "ignored" });
    expect(tryPairingCode(pairing, undefined, at)).toEqual({ kind: "ignored" });
  });

  it("is spent by the fifth wrong try, so a stranger can't guess it", () => {
    let pairing: Pairing | null = newPairing("ABCDEFGH", at);
    for (let wrong = 1; wrong <= 4; wrong++) {
      const result = tryPairingCode(pairing, `WRONG00${wrong}`, minutes(1));
      expect(result.kind).toBe("wrong");
      pairing = result.kind === "wrong" ? result.remaining : null;
      expect(pairing).not.toBeNull();
    }
    expect(tryPairingCode(pairing, "WRONG005", minutes(1))).toEqual({ kind: "wrong", remaining: null });
    // With the code spent, even the right one gets nothing.
    expect(tryPairingCode(null, "ABCDEFGH", minutes(1))).toEqual({ kind: "ignored" });
  });

  it("is judged on the whole code: a prefix, an extra character or another length is wrong", () => {
    const pairing = newPairing("ABCDEFGH", at);
    for (const sent of ["ABCDEFG", "ABCDEFGHI", "ABCDEFGX", ""]) expect(tryPairingCode(pairing, sent, minutes(1)).kind).toBe("wrong");
  });
});

describe("a paired person on disk", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "surehand-pairing-"));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("is kept for the next start, and forgotten together with the code waiting", async () => {
    const person = pairedPerson<{ readonly id: string }>(join(folder, "channel"));
    expect(await person.owner()).toBeNull();
    await person.setOwner({ id: "1" });
    await person.newPairing("ABCDEFGH", at);
    expect(await pairedPerson<{ readonly id: string }>(join(folder, "channel")).owner()).toEqual({ id: "1" });
    expect(await person.pairing()).toMatchObject({ code: "ABCDEFGH" });
    await person.forget();
    expect(await person.owner()).toBeNull();
    expect(await person.pairing()).toBeNull();
  });
});
