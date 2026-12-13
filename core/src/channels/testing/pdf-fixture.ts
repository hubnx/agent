// Small PDFs written by hand for tests, so no test needs a file from outside or a network: pages of text, and "scans"
// (pages that are one picture and no text). Nothing here is read by shipped code.

import { deflateSync } from "node:zlib";

type Part = { readonly objectNumber: number; readonly body: Buffer };

const latin1 = (text: string) => Buffer.from(text, "latin1");
const escaped = (text: string) => text.replace(/[\\()]/g, (character) => `\\${character}`);

function assemble(objects: readonly Part[]): Uint8Array {
  const chunks: Buffer[] = [latin1("%PDF-1.4\n")];
  const offsets = new Map<number, number>();
  let length = chunks[0]!.length;
  for (const object of [...objects].sort((a, b) => a.objectNumber - b.objectNumber)) {
    offsets.set(object.objectNumber, length);
    const entry = Buffer.concat([latin1(`${object.objectNumber} 0 obj\n`), object.body, latin1("\nendobj\n")]);
    chunks.push(entry);
    length += entry.length;
  }
  const count = Math.max(...objects.map((object) => object.objectNumber)) + 1;
  const table = ["xref", `0 ${count}`, "0000000000 65535 f "];
  for (let number = 1; number < count; number++) table.push(`${String(offsets.get(number) ?? 0).padStart(10, "0")} 00000 n `);
  chunks.push(latin1(`${table.join("\n")}\ntrailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

const stream = (dictionary: string, data: Buffer) => Buffer.concat([latin1(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, latin1("\nendstream")]);

/** Text wrapped into lines of about this many characters: PDF.js leaves out what runs off the page, so long text must wrap. */
const lineLength = 80;

/** A PDF with one page for each text, the text set in Helvetica at the top of its page, wrapped to fit. */
export function textPdf(pages: readonly string[]): Uint8Array {
  const objects: Part[] = [{ objectNumber: 3, body: latin1("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>") }];
  const kids: string[] = [];
  pages.forEach((text, index) => {
    const pageNumber = 4 + index * 2;
    kids.push(`${pageNumber} 0 R`);
    const lines = text.match(new RegExp(`.{1,${lineLength}}(\\s|$)|.{1,${lineLength}}`, "g")) ?? [""];
    const content = latin1(`BT /F1 10 Tf 12 TL 50 750 Td ${lines.map((line) => `(${escaped(line)}) Tj T*`).join(" ")} ET`);
    objects.push({ objectNumber: pageNumber, body: latin1(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNumber + 1} 0 R >>`) });
    objects.push({ objectNumber: pageNumber + 1, body: stream("", content) });
  });
  objects.push({ objectNumber: 1, body: latin1("<< /Type /Catalog /Pages 2 0 R >>") });
  objects.push({ objectNumber: 2, body: latin1(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`) });
  return assemble(objects);
}

/** One flat color, as an RGB picture of `width` by `height` pixels (red, green, blue 0–255). */
export type SolidPicture = { readonly width: number; readonly height: number; readonly color: readonly [number, number, number] };

/** A PDF with one page for each picture, the picture covering the page and the page carrying no text: a scan. */
export function scannedPdf(pictures: readonly SolidPicture[]): Uint8Array {
  const objects: Part[] = [];
  const kids: string[] = [];
  pictures.forEach((picture, index) => {
    const pageNumber = 3 + index * 3;
    kids.push(`${pageNumber} 0 R`);
    const pixels = Buffer.alloc(picture.width * picture.height * 3);
    // Black is what a new buffer holds: a big black picture (a PDF bomb's) needs no pass over its pixels.
    if (picture.color.some((part) => part !== 0)) for (let at = 0; at < pixels.length; at += 3) pixels.set(picture.color, at);
    objects.push({ objectNumber: pageNumber, body: latin1(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${pageNumber + 2} 0 R >> >> /Contents ${pageNumber + 1} 0 R >>`) });
    objects.push({ objectNumber: pageNumber + 1, body: stream("", latin1("q 612 0 0 792 0 0 cm /Im0 Do Q")) });
    objects.push({
      objectNumber: pageNumber + 2,
      body: stream(`/Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(pixels)),
    });
  });
  objects.push({ objectNumber: 1, body: latin1("<< /Type /Catalog /Pages 2 0 R >>") });
  objects.push({ objectNumber: 2, body: latin1(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pictures.length} >>`) });
  return assemble(objects);
}

/** A page of no text and no picture: a PDF that is neither readable text nor a scan. */
export function blankPdf(): Uint8Array {
  return assemble([
    { objectNumber: 1, body: latin1("<< /Type /Catalog /Pages 2 0 R >>") },
    { objectNumber: 2, body: latin1("<< /Type /Pages /Kids [3 0 R] /Count 1 >>") },
    { objectNumber: 3, body: latin1("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>") },
  ]);
}

/**
 * A page whose one content stream is `megabytes` of text-showing operators, deflated to a few hundred kilobytes: a small
 * file that takes PDF.js many seconds to read (a bomb), so a test can end the reading before it is done.
 */
export function slowToReadPdf(megabytes: number): Uint8Array {
  const unit = latin1("(AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA) Tj ");
  const repeat = Math.ceil((megabytes * 1024 * 1024) / unit.length);
  const content = Buffer.concat([latin1("BT /F1 10 Tf 50 750 Td "), Buffer.alloc(unit.length * repeat).fill(unit), latin1(" ET")]);
  return assemble([
    { objectNumber: 1, body: latin1("<< /Type /Catalog /Pages 2 0 R >>") },
    { objectNumber: 2, body: latin1("<< /Type /Pages /Kids [4 0 R] /Count 1 >>") },
    { objectNumber: 3, body: latin1("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>") },
    { objectNumber: 4, body: latin1("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>") },
    { objectNumber: 5, body: stream("/Filter /FlateDecode", deflateSync(content, { level: 9 })) },
  ]);
}
