// Refuses a test run while a workspace package (core, cli, app) is installed on its own. pnpm 12, run inside a
// package's folder (`cd app && pnpm build`, `pnpm exec`) before the workspace's own install is current, installs that
// package again by itself: its own pnpm-lock.yaml and node_modules/.pnpm, every range resolved afresh. Tests then fail
// where no code is wrong (a vi.mock lands on one copy while the module imports the other) and builds take versions
// nobody locked (seen 2026-12-12). Run first by the root `pnpm test`.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packages = ["core", "cli", "app"];
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stray = packages.filter(
  (name) => existsSync(path.join(repo, name, "pnpm-lock.yaml")) || existsSync(path.join(repo, name, "node_modules", ".pnpm")),
);
if (stray.length > 0) {
  const folders = stray.flatMap((name) => [`${name}/node_modules`, `${name}/pnpm-lock.yaml`]).join(", ");
  console.error(
    `STRAY_INSTALL: ${stray.join(", ")} installed on its own, not at the workspace's versions. ` +
      `Move ${folders} to the Trash, then run \`pnpm install --frozen-lockfile --prefer-offline\` at the top.`,
  );
  process.exit(1);
}
console.log(`stray-install: ${packages.join(", ")} use the workspace's install`);
