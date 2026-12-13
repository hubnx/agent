// Builds the app's Node parts (docs/decisions/v1-app.md › 1): the main process and its preload, both CommonJS
// (a sandboxed preload must be), and hubnx Agent's core, an ES module run in a utilityProcess with everything of ours
// bundled in, and the core's PDF worker beside it (a thread of its own that the core can end: pdf.ts starts the file
// next to it, `pdf-worker.mjs`). `--mode main`, `--mode preload`, `--mode core`, `--mode pdf-worker`.
import { defineConfig } from "vite";

const entries = {
  main: { entry: "electron/main.ts", file: "electron/main.cjs", format: "cjs" },
  preload: { entry: "electron/preload.ts", file: "electron/preload.cjs", format: "cjs" },
  core: { entry: "core/main.ts", file: "core/main.mjs", format: "es" },
  "pdf-worker": { entry: "../core/src/channels/pdf-worker.ts", file: "core/pdf-worker.mjs", format: "es" },
} as const;

export default defineConfig(({ mode }) => {
  const built = entries[mode as keyof typeof entries];
  if (!built) throw new Error(`Build one of: ${Object.keys(entries).join(", ")}`);
  return {
    build: {
      ssr: built.entry,
      outDir: "dist",
      emptyOutDir: false,
      target: "node24",
      rollupOptions: {
        // The sandbox runtimes carry programs and a native library beside their code, so they stay packages, loaded
        // from node_modules: Mac and Linux's, and Windows' MXC with its subpath (`/v1`) and native bridge (koffi).
        external: ["electron", "@anthropic-ai/sandbox-runtime", /^@microsoft\/mxc-sdk(\/|$)/, /^koffi(\/|$)/],
        output: { format: built.format, entryFileNames: built.file },
      },
    },
    ssr: { noExternal: true },
  };
});
