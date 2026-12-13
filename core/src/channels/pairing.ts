// How a person is paired with a channel, the same on every one (docs/port/telegram.md › 2): the computer makes a
// one-time code, the person sends it from their own account on that channel, and only then is that account the one
// hubnx Agent answers there. A code lasts ten minutes and five wrong guesses spend it, so a stranger who finds the
// bot can neither win a race nor guess it. What differs is how a code reaches the person (Telegram's link carries it,
// Discord's message is typed), so each channel brings its own code, and the rule and the files are here.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "../storage/index.ts";

export type Pairing = { readonly code: string; readonly expiresAt: string; readonly wrongTries: number };

const pairingMinutes = 10;
const wrongCodesAllowed = 5;

/** A code a link carries (Telegram's `start` parameter): long and random, nobody types it. */
export function linkCode(): string {
  return randomBytes(18).toString("base64url");
}

// No 0, 1, I or O: a code read off a screen and typed has no look-alikes.
const typedAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Eight characters of 32 possible ones (40 bits), for a code the person types or copies into a message. */
export function typedCode(): string {
  // 32 characters and a 5-bit mask: every character equally likely, no modulo bias.
  return Array.from(randomBytes(8), (byte) => typedAlphabet[byte & 31]!).join("");
}

/** What the person typed, as a code: capitals only, with spaces and dashes ignored, so "k7m2 qx9f" is "K7M2QX9F". */
export function typedCodeFrom(text: string): string {
  return text.replace(/[\s-]/g, "").toUpperCase();
}
/** Whether a message is an attempt at a typed code (eight letters or digits), so ordinary chat never spends tries. */
export function looksLikeTypedCode(text: string): boolean {
  return /^[A-Z0-9]{8}$/.test(typedCodeFrom(text));
}

export function newPairing(code: string, now: Date): Pairing {
  return { code, expiresAt: new Date(now.getTime() + pairingMinutes * 60_000).toISOString(), wrongTries: 0 };
}

/**
 * What a message did to the pairing waiting for it: `paired` (the code was right: the sender is the person),
 * `wrong` (a guess: `remaining` is the code with one more try spent, or null once five are used and a new code has to be
 * made on the computer), or `ignored` (nothing waiting, the code expired, or the message wasn't an attempt).
 */
export type PairingAttempt = { readonly kind: "paired" } | { readonly kind: "wrong"; readonly remaining: Pairing | null } | { readonly kind: "ignored" };

/** `sent`: the code in the message, or undefined when the message wasn't an attempt at one. */
export function tryPairingCode(pairing: Pairing | null, sent: string | undefined, now: Date): PairingAttempt {
  if (!pairing || Date.parse(pairing.expiresAt) < now.getTime()) return { kind: "ignored" };
  if (sent === undefined) return { kind: "ignored" };
  const wanted = Buffer.from(pairing.code);
  const given = Buffer.from(sent);
  // Compared in constant time: how soon a wrong code is refused says nothing about how much of it was right.
  if (wanted.length === given.length && timingSafeEqual(wanted, given)) return { kind: "paired" };
  return { kind: "wrong", remaining: pairing.wrongTries + 1 >= wrongCodesAllowed ? null : { ...pairing, wrongTries: pairing.wrongTries + 1 } };
}

/** Who a channel is paired with and the code waiting for them, kept in the channel's own folder of the data folder. */
export function pairedPerson<Owner>(folder: string) {
  const path = (name: string) => join(folder, name);
  async function readJson<T>(name: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(path(name), "utf8")) as T;
    } catch {
      return null;
    }
  }
  const writeJson = (name: string, value: unknown) => writeWhole(path(name), JSON.stringify(value));
  return {
    owner: () => readJson<Owner>("owner.json"),
    setOwner: (owner: Owner) => writeJson("owner.json", owner),
    pairing: () => readJson<Pairing>("pairing.json"),
    setPairing: (pairing: Pairing | null) => writeJson("pairing.json", pairing),
    /** A new one-time code, replacing any earlier one. */
    async newPairing(code: string, now: Date): Promise<Pairing> {
      const pairing = newPairing(code, now);
      await writeJson("pairing.json", pairing);
      return pairing;
    },
    /** Unpaired, and the code waiting gone with it (the channel disconnected in Settings). */
    async forget(): Promise<void> {
      await writeJson("owner.json", null);
      await writeJson("pairing.json", null);
    },
  };
}
