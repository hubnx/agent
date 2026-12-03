// The system's encryption for the app's keys (key-store.ts), through Electron's safeStorage: the macOS keychain, DPAPI
// on Windows, a secret service on Linux. Where it would fall back to a fixed password (Linux with no secret service),
// it refuses, never uses the fallback (docs/decisions/v1-app.md › 5).
import { safeStorage } from "electron";
import { words } from "../src/shared/words.ts";
import type { KeyCipher, KeyStoreState } from "./key-store.ts";

export function safeStorageCipher(): KeyCipher {
  return {
    // Said from the platform alone: asking safeStorage whether it's available starts its encryptor, which on a Mac
    // reaches the keychain; that waits for a key to be kept or read. Linux names its chosen store without opening it.
    state(): KeyStoreState {
      if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text") return { kind: "refused", reason: words.keys.noSecretService };
      return { kind: "ready", note: process.platform === "win32" ? words.keys.windowsNote : null };
    },
    async encrypt(text) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error(words.keys.noKeychain);
      return safeStorage.encryptStringAsync(text);
    },
    async decrypt(data) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error(words.keys.noKeychain);
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data);
      return { text: result, stale: shouldReEncrypt };
    },
  };
}
