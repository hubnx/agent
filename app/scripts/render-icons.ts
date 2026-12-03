/**
 * Draws hubnx Agent's icons from brand/icon.svg and brand/tray.svg, the two sources:
 * - brand/icon-512.png, the tile as a full-bleed square (installers and stores take theirs from it in step 5);
 * - brand/tray/: the menu-bar icon as macOS template images (black on clear, which macOS colors to fit the bar), at
 *   16 and 32 px, idle and waiting (a dot at the top right, cut clear around it, while a yes waits).
 * Run after changing either source:   pnpm exec node scripts/render-icons.ts
 * Copied from Songbrew's render-icons.ts until a shared one is extracted.
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { appFolder } from "./start.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; // playwright-core brings none
const brand = path.join(appFolder, "brand");
const icon = readFileSync(path.join(brand, "icon.svg"), "utf8");
const tray = readFileSync(path.join(brand, "tray.svg"), "utf8");

// The waiting dot, from the glyph's own units: a disc at the top right with a clear ring cut around it.
const waiting = tray
  .replace('<g fill="#000">', '<mask id="cut"><rect x="0" y="0" width="64" height="64" fill="#fff"/><circle cx="44" cy="16" r="9.5" fill="#000"/></mask><g fill="#000" mask="url(#cut)">')
  .replace("</svg>", '<circle cx="44" cy="16" r="6.5" fill="#000"/></svg>');

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  async function draw(svg: string, size: number, file: string): Promise<void> {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" style="display:block" `)}</body>`);
    await page.screenshot({ path: file, omitBackground: true });
    console.log(`drew ${path.relative(appFolder, file)}`);
  }
  // The tile alone, corners squared: platforms round their own.
  for (const part of ['viewBox="0 0 64 64"', 'rx="14"']) if (!icon.includes(part)) throw new Error(`ICON_SHAPE_CHANGED: ${part} is gone; update the crop in render-icons.ts`);
  await draw(icon.replace('viewBox="0 0 64 64"', 'viewBox="4 4 56 56"').replace('rx="14"', 'rx="0"'), 512, path.join(brand, "icon-512.png"));
  mkdirSync(path.join(brand, "tray"), { recursive: true });
  for (const [name, svg] of [["idle", tray], ["waiting", waiting]] as const) {
    await draw(svg, 16, path.join(brand, "tray", `${name}Template.png`));
    await draw(svg, 32, path.join(brand, "tray", `${name}Template@2x.png`));
  }
} finally {
  await browser.close();
}
