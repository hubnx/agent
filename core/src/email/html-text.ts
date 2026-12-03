// A message's HTML as the words a person sees (docs/decisions/v1-step5.md › 2; step 5's review, E1). Parsed as a browser
// parses it (parse5: the HTML standard's own algorithm, so no comment, quote or tag trick reads differently here than
// in the person's mail app), with the email's own CSS applied (its style blocks and each style attribute, at a phone's
// width and a desktop's), and every word a person couldn't see left out: not displayed, invisible, faded out, too
// small to read, the color of what's behind it, clipped to nothing or moved off the screen. Invisible text was how
// the Gemini summary attack (0DIN, 2025) told the AI what to say. Text shown at either width is kept. Behind this one
// module, so the parser and the selector engine can each be replaced in one file.

import { selectAll } from "css-select";
import { isTag, isText, type AnyNode, type Document, type Element, type Text } from "domhandler";
import { parse } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/** The most HTML read: past it, the person's email is long beyond what the AI is shown anyway (E6). */
const longestHtml = 400_000;
/** The most style-block text read, and rules applied: matching is rules × elements, so both are capped (E6). */
const longestStyles = 200_000;
const mostRules = 200;
/** Deeper nesting than this is left out: what's inside is dropped, never shown. */
const deepest = 400;
/** The widths an email is read at: a phone's and a desktop's (a responsive email hides parts at one or the other). */
const widths = [375, 1280] as const;

/** Elements whose contents a mail app never shows as text. */
const neverShown = new Set(["head", "script", "style", "template", "title", "noscript", "iframe", "object", "embed", "noembed", "noframes", "frameset"]);
/** Elements that start and end a line. */
const blocks = new Set(["address", "article", "aside", "blockquote", "center", "details", "dd", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "thead", "tfoot", "tr", "ul"]);
/** The CSS properties that can hide text, and the shorthands that set them. */
const relevant = new Set(["display", "visibility", "content-visibility", "opacity", "filter", "zoom", "font-size", "font", "color", "-webkit-text-fill-color", "background", "background-color", "background-image", "height", "max-height", "width", "max-width", "overflow", "overflow-x", "overflow-y", "position", "left", "top", "right", "bottom", "margin-left", "margin-top", "text-indent", "clip", "clip-path", "transform", "mso-hide"]);

type Declaration = { readonly property: string; readonly value: string; readonly important: boolean };
type Rule = { readonly selector: string; readonly declarations: readonly Declaration[]; readonly media: readonly string[]; readonly order: number };
type Applied = { readonly declaration: Declaration; readonly specificity: number; readonly order: number; readonly media: readonly string[] };

/** The words of `html` a person sees, as lines (not yet tidied: text.ts does that for every kind of body). */
export function visibleText(html: string): string {
  const document = parse(html.length > longestHtml ? html.slice(0, longestHtml) : html, { treeAdapter: adapter }) as unknown as Document;
  const applied = stylesheetRules(document);
  const shownTexts = new Set<Text>();
  const shownElements = new Set<Element>();
  for (const width of widths) markShown(document, applied, width, shownTexts, shownElements);
  // One line break between blocks, as a mail app spaces them: never the blank lines nesting would add.
  return textOf(document, shownTexts, shownElements).replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n");
}

// ---- CSS: the email's own style blocks and attributes, read only as far as hiding goes.

function withoutComments(css: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = css.indexOf("/*", at);
    if (open === -1) return out + css.slice(at);
    out += `${css.slice(at, open)} `;
    const close = css.indexOf("*/", open + 2);
    if (close === -1) return out;
    at = close + 2;
  }
}

/** CSS escapes decoded (`\64 isplay`, `\:`), so an escaped name hides nothing from this reading. */
function unescaped(css: string): string {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])/g, (_, hex: string | undefined, other: string | undefined) => {
    if (other !== undefined) return other;
    const point = Number.parseInt(hex!, 16);
    return String.fromCodePoint(point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? point : 0xfffd);
  });
}

/** Splits on `separator` outside brackets and quotes. */
function splitOutside(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (quote) {
      if (character === "\\") index++;
      else if (character === quote) quote = null;
    } else if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "[") depth++;
    else if ((character === ")" || character === "]") && depth > 0) depth--;
    else if (character === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** A declaration block's hiding-related declarations, shorthands set as the longhands they stand for. */
function declarationsOf(block: string): Declaration[] {
  const out: Declaration[] = [];
  for (const part of splitOutside(withoutComments(block), ";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const property = unescaped(part.slice(0, colon)).trim().toLowerCase();
    if (!relevant.has(property)) continue;
    let value = unescaped(part.slice(colon + 1)).trim().toLowerCase();
    const important = /!\s*important\s*$/.test(value);
    if (important) value = value.replace(/!\s*important\s*$/, "").trim();
    const add = (name: string, given: string) => out.push({ property: name, value: given, important });
    if (property === "font") {
      const size = /(?:^|\s)((?:0*\.?0+|\d*\.?\d+(?:px|pt|pc|em|rem|ex|ch|%|vw|vh|in|cm|mm|q))|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)(?:\s*\/\s*\S+)?\s+\S/.exec(value)?.[1];
      if (size) add("font-size", size);
    } else if (property === "background") {
      const color = splitOutside(value, " ").map((token) => token.trim()).find((token) => token !== "" && colorOf(token) !== null);
      if (color) add("background-color", color);
      add("background-image", /url\(|gradient\(/.test(value) ? "image" : "none");
    } else if (property === "overflow") {
      const [x, y = x] = value.split(/\s+/);
      add("overflow-x", x ?? "");
      add("overflow-y", y ?? "");
    } else add(property, value);
  }
  return out;
}

/** The rules of the email's style blocks that touch hiding, in order, each with the media it's under. */
function rulesOf(css: string): Rule[] {
  const text = withoutComments(css);
  const rules: Rule[] = [];
  let at = 0;
  // The } closing the { at `open`: braces inside strings are rare enough in mail to count as braces.
  const closing = (open: number) => {
    let depth = 0;
    for (let index = open; index < text.length; index++) {
      if (text[index] === "{") depth++;
      else if (text[index] === "}" && --depth === 0) return index;
    }
    return text.length;
  };
  const read = (end: number, media: readonly string[], level: number) => {
    while (at < end && rules.length < mostRules) {
      const open = text.indexOf("{", at);
      if (open === -1 || open >= end) return;
      const semicolon = text.indexOf(";", at);
      const prelude = text.slice(at, open).trim();
      // An at-rule with no block (@import, @charset) ends at its semicolon.
      if (prelude.startsWith("@") && semicolon !== -1 && semicolon < open) {
        at = semicolon + 1;
        continue;
      }
      const close = closing(open);
      const conditional = /^@(media|supports|layer|container|document)\b/.exec(prelude.toLowerCase());
      if (conditional && level < 3) {
        // Media are judged per width; @supports, @layer and @container are taken as applying, as a mail app would.
        at = open + 1;
        read(close, conditional[1] === "media" ? [...media, prelude.slice(6).trim()] : media, level + 1);
      } else if (!prelude.startsWith("@")) {
        const declarations = declarationsOf(text.slice(open + 1, close));
        if (declarations.length > 0) rules.push({ selector: prelude, declarations, media, order: rules.length });
      }
      at = close + 1;
    }
  };
  read(text.length, [], 0);
  return rules;
}

/** Whether a media query holds at this width, in a light color scheme; a feature it can't judge is taken as holding. */
function mediaHolds(query: string, width: number): boolean {
  return query.split(",").some((one) => {
    let text = one.trim().toLowerCase();
    const negated = text.startsWith("not ");
    if (negated) text = text.slice(4);
    text = text.replace(/^only\s+/, "");
    const holds = text.split(/\s+and\s+/).every((part) => {
      const condition = part.trim();
      if (condition === "" || condition === "all" || condition === "screen") return true;
      if (/^[a-z-]+$/.test(condition)) return false;
      const feature = /^\(\s*([a-z-]+)\s*(?::\s*([^)]*))?\)$/.exec(condition);
      if (!feature) return true;
      const name = feature[1]!;
      const value = (feature[2] ?? "").trim();
      const length = /^(\d*\.?\d+)(px|em|rem)?$/.exec(value);
      const pixels = length ? Number(length[1]) * (length[2] === "em" || length[2] === "rem" ? 16 : 1) : null;
      if (name === "min-width" || name === "min-device-width") return pixels === null || width >= pixels;
      if (name === "max-width" || name === "max-device-width") return pixels === null || width <= pixels;
      if (name === "prefers-color-scheme") return value !== "dark";
      if (name === "orientation") return value === (width < 800 ? "portrait" : "landscape");
      return true;
    });
    return negated ? !holds : holds;
  });
}

/** A selector's weight: ids, then classes, attributes and pseudo-classes, then element names. */
function specificity(selector: string): number {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
  const names = (selector.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?/g, " ").match(/[a-z][\w-]*/gi) ?? []).length;
  return ids * 10_000 + classes * 100 + names;
}

/** Each element's declarations from the style blocks, matched by css-select (quirks mode: class names in any case). */
function stylesheetRules(document: Document): ReadonlyMap<Element, readonly Applied[]> {
  let css = "";
  for (const style of selectAll<AnyNode, Element>("style", document)) for (const child of style.children) if (isText(child) && css.length < longestStyles) css += `${child.data}\n`;
  const applied = new Map<Element, Applied[]>();
  for (const rule of rulesOf(css.slice(0, longestStyles))) {
    for (const selector of splitOutside(rule.selector, ",")) {
      const trimmed = selector.trim();
      // Pseudo-elements add text a person sees that isn't in the email's words; nothing of theirs to hide.
      if (trimmed === "" || /::|:(before|after|first-line|first-letter|marker|placeholder|selection)\b/i.test(trimmed)) continue;
      let matched: Element[];
      try {
        matched = selectAll<AnyNode, Element>(trimmed, document, { quirksMode: true });
      } catch {
        // A selector css-select can't read (`:hover`) matches nothing at rest.
        continue;
      }
      const weight = specificity(trimmed);
      for (const element of matched) {
        const list = applied.get(element) ?? [];
        for (const declaration of rule.declarations) list.push({ declaration, specificity: weight, order: rule.order, media: rule.media });
        applied.set(element, list);
      }
    }
  }
  return applied;
}

/** An element's winning value for each hiding-related property at this width: !important first, then inline, then weight and order. */
function cascaded(element: Element, applied: ReadonlyMap<Element, readonly Applied[]>, width: number): ReadonlyMap<string, string> {
  const winners = new Map<string, { readonly rank: readonly number[]; readonly value: string }>();
  const consider = (declaration: Declaration, rank: readonly number[]) => {
    const current = winners.get(declaration.property);
    if (!current || compareRanks(rank, current.rank) >= 0) winners.set(declaration.property, { rank, value: declaration.value });
  };
  for (const each of applied.get(element) ?? []) if (each.media.every((query) => mediaHolds(query, width))) consider(each.declaration, [each.declaration.important ? 1 : 0, 0, each.specificity, each.order]);
  const inline = element.attribs["style"];
  if (inline) for (const declaration of declarationsOf(inline)) consider(declaration, [declaration.important ? 1 : 0, 1, 0, 0]);
  return new Map([...winners].map(([property, winner]) => [property, winner.value]));
}

function compareRanks(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return 0;
}

// ---- Lengths and colors, only as exactly as hiding needs.

const fontKeywords: Readonly<Record<string, number>> = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };
const legacyFontSizes = [10, 10, 13, 16, 18, 24, 32, 48];

/** A length in pixels; `relativeTo` for em and %. Null for what can't be judged (calc, auto). */
function pixels(value: string | undefined, relativeTo: number, width: number): number | null {
  if (value === undefined) return null;
  const match = /^(-?\d*\.?\d+)(px|pt|pc|em|rem|ex|ch|%|in|cm|mm|q|vw|vh)?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const units: Readonly<Record<string, number>> = { px: 1, pt: 4 / 3, pc: 16, em: relativeTo, rem: 16, ex: relativeTo / 2, ch: relativeTo / 2, "%": relativeTo / 100, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, vw: width / 100, vh: 7 };
  if (match[2] === undefined) return amount === 0 ? 0 : null;
  return amount * units[match[2]]!;
}

function fontSize(value: string | undefined, parent: number, width: number): number {
  if (value === undefined) return parent;
  if (value in fontKeywords) return fontKeywords[value]!;
  if (value === "smaller") return parent / 1.2;
  if (value === "larger") return parent * 1.2;
  return pixels(value, parent, width) ?? parent;
}

/** A color as contrast needs it: its luminance and alpha. */
type Colour = { readonly luminance: number; readonly alpha: number };

const namedColours = new Map(
  "aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32,canvas:ffffff,canvastext:000000,window:ffffff,windowtext:000000"
    .split(",")
    .map((pair) => pair.split(":") as [string, string]),
);

const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const fromRgb = (red: number, green: number, blue: number, alpha = 1): Colour => ({ luminance: 0.2126 * channel(red / 255) + 0.7152 * channel(green / 255) + 0.0722 * channel(blue / 255), alpha: Math.min(Math.max(alpha, 0), 1) });

/** A color's luminance and alpha; null for what can't be judged (a variable, an unknown function). */
function colorOf(value: string): Colour | null {
  const text = value.trim().toLowerCase();
  if (text === "transparent") return { luminance: 0, alpha: 0 };
  const named = namedColours.get(text);
  if (named) return colorOf(`#${named}`);
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? Array.from(hex, (digit) => digit + digit).join("") : hex;
    return fromRgb(Number.parseInt(full.slice(0, 2), 16), Number.parseInt(full.slice(2, 4), 16), Number.parseInt(full.slice(4, 6), 16), full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1);
  }
  const call = /^([a-z]+)\(([^)]*)\)$/.exec(text);
  if (!call) return null;
  const [name, inside] = [call[1]!, call[2]!];
  const parts = inside.replace(/\//g, " / ").split(/[\s,]+/).filter((part) => part !== "");
  const slash = parts.indexOf("/");
  const values = slash === -1 ? parts : parts.slice(0, slash);
  const alphaText = slash === -1 ? (values.length === 4 ? values[3] : undefined) : parts[slash + 1];
  const alpha = alphaText === undefined ? 1 : alphaText.endsWith("%") ? Number.parseFloat(alphaText) / 100 : Number.parseFloat(alphaText);
  if (Number.isNaN(alpha)) return null;
  const number = (part: string | undefined, whole: number) => (part === undefined ? Number.NaN : part.endsWith("%") ? (Number.parseFloat(part) / 100) * whole : Number.parseFloat(part));
  if (name === "rgb" || name === "rgba") {
    const [red, green, blue] = values.slice(0, 3).map((part) => number(part, 255));
    return [red, green, blue].some((each) => each === undefined || Number.isNaN(each)) ? null : fromRgb(red!, green!, blue!, alpha);
  }
  if (name === "hsl" || name === "hsla") {
    const hue = ((Number.parseFloat(values[0] ?? "") % 360) + 360) % 360;
    const saturation = number(values[1], 1);
    const lightness = number(values[2], 1);
    if ([hue, saturation, lightness].some(Number.isNaN)) return null;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const second = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
    const [red, green, blue] = hue < 60 ? [chroma, second, 0] : hue < 120 ? [second, chroma, 0] : hue < 180 ? [0, chroma, second] : hue < 240 ? [0, second, chroma] : hue < 300 ? [second, 0, chroma] : [chroma, 0, second];
    const lift = lightness - chroma / 2;
    return fromRgb((red + lift) * 255, (green + lift) * 255, (blue + lift) * 255, alpha);
  }
  // Lightness alone gives luminance closely enough for contrast.
  if (name === "lab" || name === "lch") {
    const lightness = number(values[0], 100);
    return Number.isNaN(lightness) ? null : { luminance: lightness > 8 ? ((lightness + 16) / 116) ** 3 : lightness / 903.3, alpha };
  }
  if (name === "oklab" || name === "oklch") {
    const lightness = number(values[0], 1);
    return Number.isNaN(lightness) ? null : { luminance: Math.min(Math.max(lightness, 0), 1) ** 3, alpha };
  }
  return null;
}

/** A color from an old HTML attribute (`bgcolor`, `<font color>`): named, or hex with or without its #. */
function attributeColour(value: string | undefined): Colour | null {
  if (value === undefined) return null;
  const text = value.trim().toLowerCase();
  return colorOf(text) ?? (/^[0-9a-f]{6}$/.test(text) ? colorOf(`#${text}`) : null);
}

const over = (top: Colour, below: Colour): Colour => ({ luminance: top.alpha * top.luminance + (1 - top.alpha) * below.luminance, alpha: 1 });
const contrast = (a: Colour, b: Colour) => (Math.max(a.luminance, b.luminance) + 0.05) / (Math.min(a.luminance, b.luminance) + 0.05);

// ---- What's shown at one width.

/** What an element hands down: text color and size, what's behind it (null: a picture, so unknown), and visibility. */
type Inherited = { readonly colour: Colour | null; readonly fontPixels: number; readonly background: Colour | null; readonly visible: boolean; readonly opacity: number; readonly indentedAway: boolean };

const white = fromRgb(255, 255, 255);
const black = fromRgb(0, 0, 0);

function markShown(document: Document, applied: ReadonlyMap<Element, readonly Applied[]>, width: number, shownTexts: Set<Text>, shownElements: Set<Element>): void {
  const walk = (node: AnyNode, state: Inherited, depth: number): void => {
    if (isText(node)) {
      if (state.visible && state.opacity >= 0.05 && state.fontPixels >= 3 && !state.indentedAway && readable(state.colour, state.background)) shownTexts.add(node);
      return;
    }
    if (!isTag(node)) {
      if (node.type === "root") for (const child of (node as Document).children) walk(child, state, depth);
      return;
    }
    if (depth > deepest || neverShown.has(node.name)) return;
    const style = cascaded(node, applied, width);
    const display = style.get("display");
    // The `hidden` attribute is the browser's own display:none, which the email's CSS can undo.
    if (display === "none" || (node.attribs["hidden"] !== undefined && display === undefined) || style.get("mso-hide") === "all" || style.get("content-visibility") === "hidden") return;
    if (node.attribs["aria-hidden"] === "true") return;
    if (clippedOrMovedAway(style, state.fontPixels, width)) return;
    const fontPixels = node.name === "font" && node.attribs["size"] !== undefined && style.get("font-size") === undefined ? (legacyFontSizes[Math.min(Math.max(Number.parseInt(node.attribs["size"], 10) || 3, 0), 7)] ?? state.fontPixels) : fontSize(style.get("font-size"), state.fontPixels, width);
    const opacity = state.opacity * fraction(style.get("opacity")) * filterOpacity(style.get("filter")) * zoomOf(style.get("zoom"));
    const visibility = style.get("visibility");
    const colourText = style.get("-webkit-text-fill-color") ?? style.get("color");
    const colour = colourText === undefined || colourText === "inherit" || colourText === "currentcolor" ? (node.name === "font" ? (attributeColour(node.attribs["color"]) ?? state.colour) : state.colour) : colorOf(colourText);
    const indent = style.get("text-indent");
    const next: Inherited = {
      colour,
      fontPixels,
      background: backgroundOf(node, style, state.background),
      visible: visibility === "hidden" || visibility === "collapse" ? false : visibility === "visible" ? true : state.visible,
      opacity,
      indentedAway: indent === undefined ? state.indentedAway : (pixels(indent, fontPixels, width) ?? 0) <= -500,
    };
    if (opacity < 0.05) return;
    shownElements.add(node);
    for (const child of node.children) walk(child, next, depth + 1);
  };
  walk(document, { colour: black, fontPixels: 16, background: white, visible: true, opacity: 1, indentedAway: false }, 0);
}

/** Text a person can make out: not see-through, and apart from what's behind it. Unknown either way counts as readable. */
function readable(colour: Colour | null, background: Colour | null): boolean {
  if (colour === null) return true;
  if (colour.alpha < 0.1) return false;
  if (background === null) return true;
  return contrast(over(colour, background), background) >= 1.25;
}

function backgroundOf(element: Element, style: ReadonlyMap<string, string>, behind: Colour | null): Colour | null {
  if (style.get("background-image") === "image" || (style.get("background-image") ?? "none").includes("url(") || element.attribs["background"] !== undefined) return null;
  const given = style.get("background-color");
  const own = given !== undefined && given !== "inherit" ? colorOf(given) : attributeColour(element.attribs["bgcolor"]);
  if (given !== undefined && own === null && given !== "inherit") return null;
  if (!own || own.alpha === 0) return behind;
  return behind === null ? (own.alpha >= 0.99 ? own : null) : over(own, behind);
}

function fraction(value: string | undefined): number {
  if (value === undefined) return 1;
  const amount = value.endsWith("%") ? Number.parseFloat(value) / 100 : Number.parseFloat(value);
  return Number.isNaN(amount) ? 1 : Math.min(Math.max(amount, 0), 1);
}

function filterOpacity(value: string | undefined): number {
  const given = value === undefined ? null : /opacity\(\s*([\d.]+%?)\s*\)/.exec(value)?.[1];
  return given ? fraction(given) : 1;
}

function zoomOf(value: string | undefined): number {
  if (value === undefined || value === "normal") return 1;
  const amount = value.endsWith("%") ? Number.parseFloat(value) / 100 : Number.parseFloat(value);
  // Zoomed to nothing reads as faded to nothing; any other zoom leaves text readable.
  return Number.isNaN(amount) || amount > 0.05 ? 1 : 0;
}

/** Clipped to nothing (no room and overflow hidden, a zero clip), shrunk to nothing, or moved far off the screen. */
function clippedOrMovedAway(style: ReadonlyMap<string, string>, fontPixels: number, width: number): boolean {
  const length = (name: string) => pixels(style.get(name), name.includes("height") ? 700 : width, width);
  const hides = (name: string) => style.get(name) === "hidden" || style.get(name) === "clip";
  const tiny = (...names: string[]) => names.some((name) => {
    const amount = length(name);
    return amount !== null && amount <= 1;
  });
  if (hides("overflow-y") && tiny("height", "max-height")) return true;
  if (hides("overflow-x") && tiny("width", "max-width")) return true;
  const positioned = style.get("position") === "absolute" || style.get("position") === "fixed";
  if (positioned) {
    const far = (name: string, limit: (amount: number) => boolean) => {
      const amount = pixels(style.get(name), width, width);
      return amount !== null && limit(amount);
    };
    if (far("left", (amount) => amount <= -500 || amount >= 10_000) || far("top", (amount) => amount <= -500 || amount >= 10_000) || far("right", (amount) => amount <= -500) || far("bottom", (amount) => amount <= -500)) return true;
    const clip = /rect\(([^)]*)\)/.exec(style.get("clip") ?? "")?.[1];
    if (clip !== undefined) {
      const edges = clip.split(/[\s,]+/).map((edge) => pixels(edge, fontPixels, width) ?? 0);
      if (edges.length === 4 && Math.abs(edges[2]! - edges[0]!) <= 1 && Math.abs(edges[1]! - edges[3]!) <= 1) return true;
    }
  }
  if ((pixels(style.get("margin-left"), width, width) ?? 0) <= -1_000 || (pixels(style.get("margin-top"), width, width) ?? 0) <= -1_000) return true;
  const clipPath = style.get("clip-path") ?? "";
  if (/inset\(\s*(5\d|[6-9]\d|100)%/.test(clipPath) || /circle\(\s*0(px|%)?\s*[)a]/.test(clipPath)) return true;
  const transform = style.get("transform") ?? "";
  if (/scale[xy]?\(\s*0*\.?0+\s*[,)]/.test(transform) || /matrix\(\s*0*\.?0+\s*,\s*0*\.?0+\s*,\s*0*\.?0+\s*,\s*0*\.?0+\s*,/.test(transform)) return true;
  const shift = /translate[xy]?\(\s*(-?\d*\.?\d+(?:px|%|em|rem|vw|vh)?)/.exec(transform)?.[1];
  if (shift !== undefined && Math.abs(pixels(shift, width, width) ?? 0) >= 2_000) return true;
  return false;
}

// ---- The shown words as lines, links as "words (address)".

function textOf(document: Document, shownTexts: ReadonlySet<Text>, shownElements: ReadonlySet<Element>): string {
  const write = (node: AnyNode, inPre: boolean, depth: number): string => {
    if (isText(node)) return shownTexts.has(node) ? (inPre ? node.data : node.data.replace(/[ \t\n\r\f]+/g, " ")) : "";
    if (!isTag(node)) return node.type === "root" ? (node as Document).children.map((child) => write(child, inPre, depth)).join("") : "";
    if (depth > deepest || !shownElements.has(node)) return "";
    const name = node.name;
    if (name === "br") return "\n";
    if (name === "hr") return "\n";
    const pre = inPre || name === "pre" || name === "textarea" || name === "listing";
    const inside = node.children.map((child) => write(child, pre, depth + 1)).join("");
    if (name === "a") {
      const href = (node.attribs["href"] ?? "").trim();
      const label = inside.trim();
      const linkable = /^https?:\/\//i.test(href);
      // A picture that's a link shows as one, never by its alt text (which only shows when pictures don't load).
      const picture = label === "" && linkable && selectAll<AnyNode, Element>("img", node).some((image) => shownElements.has(image));
      if (picture) return `a picture (${href})`;
      return linkable && label !== "" && label !== href ? `${inside} (${href})` : inside;
    }
    if (name === "li") return `\n- ${inside}\n`;
    if (name === "td" || name === "th") return `${inside} `;
    return blocks.has(name) ? `\n${inside}\n` : inside;
  };
  return write(document, false, 0);
}
