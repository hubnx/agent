// The app's keys (docs/decisions/v1-app.md › 5): a model's key and a ChatGPT sign-in, encrypted by the system
// (Electron's safeStorage, in the main process only) and kept as `app/keys.json` in the data folder. The core's
// process asks for them by name (core/main.ts), the window only ever hands one over, from a password field, and
// never reads one back. Refused, said why, wherever the system's protection is missing.
import { readFile } from "node:fs/promises";
import { writeWhole } from "@surehand/core/storage";
import path from "node:path";

/** Whether keys can be kept here; `note` is said beside the key field (Windows' caveat). */
export type KeyStoreState = { readonly kind: "ready"; readonly note: string | null } | { readonly kind: "refused"; readonly reason: string };

/**
 * The system's encryption: safeStorage in the app (safe-storage.ts), a stand-in in tests. `state` must not reach the
 * system's key store: only a key being kept or read does (on a Mac, the keychain).
 */
export type KeyCipher = {
  state(): KeyStoreState;
  encrypt(text: string): Promise<Buffer>;
  /** `stale`: kept under a key the system has since replaced, so it's encrypted again under the new one. */
  decrypt(data: Buffer): Promise<{ readonly text: string; readonly stale: boolean }>;
};

type KeysFile = { readonly version: 1; readonly keys: Readonly<Record<string, string>> };

export function keyStore(file: string, cipher: KeyCipher) {
  // One write after another, so two saves at once can't lose either.
  let writing: Promise<void> = Promise.resolve();

  async function read(): Promise<Record<string, string>> {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<KeysFile>;
      return parsed.version === 1 && parsed.keys && typeof parsed.keys === "object" ? { ...parsed.keys } : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  function change(edit: (keys: Record<string, string>) => void): Promise<void> {
    const write = writing.then(async () => {
      const keys = await read();
      edit(keys);
      await writeWhole(file, `${JSON.stringify({ version: 1, keys } satisfies KeysFile)}\n`);
    });
    writing = write.catch(() => undefined);
    return write;
  }

  const ready = () => {
    const state = cipher.state();
    if (state.kind === "refused") throw new Error(state.reason);
  };

  return {
    state: () => cipher.state(),
    async get(name: string): Promise<string | null> {
      await writing;
      const stored = (await read())[name];
      if (stored === undefined) return null;
      ready();
      const { text, stale } = await cipher.decrypt(Buffer.from(stored, "base64"));
      if (stale) {
        const fresh = (await cipher.encrypt(text)).toString("base64");
        await change((keys) => void (keys[name] = fresh));
      }
      return text;
    },
    /** Whether a key by this name is kept: what the window may know, never the key. */
    async has(name: string): Promise<boolean> {
      await writing;
      return (await read())[name] !== undefined;
    },
    async set(name: string, value: string): Promise<void> {
      ready();
      const encrypted = (await cipher.encrypt(value)).toString("base64");
      await change((keys) => void (keys[name] = encrypted));
    },
    async remove(name: string): Promise<void> {
      await change((keys) => void delete keys[name]);
    },
  };
}

export type KeyStore = ReturnType<typeof keyStore>;
