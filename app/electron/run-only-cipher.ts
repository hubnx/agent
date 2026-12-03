// The app's checks keep keys with this instead of the system's encryption (safe-storage.ts), so a check never reaches
// the keychain (check-sign-in.ts sets SUREHAND_KEYS_FOR_THIS_RUN). Its key is made at launch and held in memory only:
// what it keeps can't be read after the app quits, so turning it on outside a check loses keys, never leaks them.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { KeyCipher } from "./key-store.ts";

export function runOnlyCipher(): KeyCipher {
  const key = randomBytes(32);
  return {
    state: () => ({ kind: "ready", note: null }),
    async encrypt(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), sealed]);
    },
    async decrypt(data) {
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return { text: Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"), stale: false };
    },
  };
}
