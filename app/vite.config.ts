// The window's page, loaded from files by Electron, hence the relative base. `pnpm build` also builds the main
// process, its preload and the core's process (electron/vite.config.ts).
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/window",
  base: "./",
  build: { outDir: "../../dist/window", emptyOutDir: true, target: "chrome140" },
  test: { root: ".", include: ["src/**/*.test.ts", "electron/**/*.test.ts", "scripts/**/*.test.ts"] },
});
