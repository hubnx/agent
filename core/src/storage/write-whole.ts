// A file replaced whole: written beside it under a name no other write uses, synced, then renamed over it, so a stop
// halfway leaves the old file or the new one, never half of each. Writes to one file in this process go one at a time:
// two at once had shared a temporary name, and one's bytes lay over the other's (step 8's review: the speed record,
// the settings). Every small JSON file hubnx Agent keeps goes through here.
import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

const writing = new Map<string, Promise<void>>();

export function writeWhole(file: string, text: string, options: { readonly mode?: number } = {}): Promise<void> {
  const write = (writing.get(file) ?? Promise.resolve()).then(async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "w", options.mode ?? 0o600);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  });
  // The next write waits for this one, whether it worked or not; this one's failure is its caller's to handle.
  const settled = write.catch(() => undefined);
  writing.set(file, settled);
  void settled.then(() => {
    if (writing.get(file) === settled) writing.delete(file);
  });
  return write;
}
