/**
 * Draws hubnx Agent's icons from brand/icon.svg and brand/tray.svg, the two sources:
 * - brand/icon-512.png, the tile as a full-bleed square (installers and stores take theirs from it in step 5);
 * - brand/tray/: the menu-bar icon as macOS template images (black on clear, which macOS colors to fit the bar), at
 *   16 and 32 px, idle and waiting (a dot at the top right, cut clear around it, while a yes waits);
 * - build-resources/appx/: the Microsoft Store package's tiles (package.ts › storeTileFiles; the Store refuses a default image).
 * Run after changing either source:   pnpm exec node scripts/render-icons.ts
 * Copied from Songbrew's render-icons.ts until a shared one is extracted.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { appFolder } from "./start.ts";
import { storeTileFiles, storeTilesFolder } from "./package.ts";
import { isBlankPng } from "./png.ts";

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
  // Each picture on a page of its own, opened at its size, then two frames before it's saved: one page resized from
  // picture to picture saved some blank and some as the last, smaller picture repeated (the Store's tiles, 2026-12-09).
  async function draw(svg: string, size: number, file: string, height = size): Promise<void> {
    const page = await browser.newPage({ viewport: { width: size, height } });
    try {
      await page.setContent(`<body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${height}" style="display:block" `)}</body>`);
      await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      const png = await page.screenshot({ omitBackground: true });
      if (isBlankPng(png)) throw new Error(`ICON_BLANK: ${path.relative(appFolder, file)} came out clear; nothing was saved`);
      writeFileSync(file, png);
      console.log(`drew ${path.relative(appFolder, file)}`);
    } finally {
      await page.close();
    }
  }
  // The tile alone, corners squared: platforms round their own.
  for (const part of ['viewBox="0 0 64 64"', 'rx="14"', 'fill="#2e7d32"', "<clipPath"]) if (!icon.includes(part)) throw new Error(`ICON_SHAPE_CHANGED: ${part} is gone; update the crop in render-icons.ts`);
  const squared = icon.replace('rx="14"', 'rx="0"');
  await draw(squared.replace('viewBox="0 0 64 64"', 'viewBox="4 4 56 56"'), 512, path.join(brand, "icon-512.png"));
  // The Store's tiles: the squared tile widened with its own green to the tile's shape, the glyph centered at the
  // tile's full height; the app list's icon is the rounded one as drawn.
  rmSync(storeTilesFolder, { recursive: true, force: true });
  mkdirSync(storeTilesFolder, { recursive: true });
  const green = squared.replace("<clipPath", '<rect x="-200" y="-200" width="464" height="464" fill="#2e7d32"/><clipPath');
  for (const tile of storeTileFiles()) {
    const units = (56 * tile.width) / tile.height;
    const svg = tile.art === "icon" ? icon : green.replace('viewBox="0 0 64 64"', `viewBox="${32 - units / 2} 4 ${units} 56"`);
    await draw(svg, tile.width, path.join(storeTilesFolder, tile.file), tile.height);
  }
  mkdirSync(path.join(brand, "tray"), { recursive: true });
  for (const [name, svg] of [["idle", tray], ["waiting", waiting]] as const) {
    await draw(svg, 16, path.join(brand, "tray", `${name}Template.png`));
    await draw(svg, 32, path.join(brand, "tray", `${name}Template@2x.png`));
  }
} finally {
  await browser.close();
}
