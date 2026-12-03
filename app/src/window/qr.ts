// A QR code as an image, drawn on this computer by `uqr` (MIT, no dependencies), the one module that uses it: a
// replacement touches only this file. Dark on a white square in both themes, as phone cameras read best.
import { renderSVG } from "uqr";
import { element } from "./dom.ts";

export function qrImage(text: string, label: string): HTMLImageElement {
  // An image of our own SVG, never markup put in the page: the window's policy allows data: images only.
  const svg = renderSVG(text, { border: 2 });
  return element("img", { className: "qr", src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, alt: label, width: 220, height: 220 });
}
