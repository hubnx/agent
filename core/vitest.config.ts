// The core's tests. They may run at background priority (macOS's `taskpolicy -b`, so a long run never slows the
// computer for whoever is using it), which throttles disk access: tests that write and lock many files (memory,
// imports, the spending record) then pass Vitest's default 5 s, a different few each run, though nothing is wrong.
// A test that truly hangs still fails, at this limit.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { testTimeout: 20_000 },
});
