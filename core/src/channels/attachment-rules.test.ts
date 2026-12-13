// What the window says before it reads a byte (docs/decisions/0.3-features.md › 1): the same plain lines the core says to
// what it is sent. Each test names the rule it guards.
import { describe, expect, it } from "vitest";
import { acceptedFilesLine, admitFiles, attachmentLimits, kindClaimed, opensWhenPressed, pdfGaveUpRefusal, pictureSizeAllowed, pictureTooBigRefusal, refusalBeforeReading, refusalLine, type FileClaim } from "./attachment-rules.ts";

const claim = (name: string, size = 1_000, mediaType = ""): FileClaim => ({ name, mediaType, size });

describe("which of the files offered fit in a message", () => {
  it("takes the files that are read and have room, in order", () => {
    const offered = [claim("a.png", 1_000, "image/png"), claim("b.pdf"), claim("c.md")];
    expect(admitFiles(offered, 5)).toEqual({ admitted: offered, refusal: null });
  });

  it("refuses a sixth file with the core's line and what is accepted, once", () => {
    const offered = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt", "g.txt"].map((name) => claim(name));
    const { admitted, refusal } = admitFiles(offered, 5);
    expect(admitted.map((file) => file.name)).toEqual(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
    expect(refusal).toBe(`“f.txt” is more than the 5 files hubnx Agent takes in one message. “g.txt” is more than the 5 files hubnx Agent takes in one message. ${acceptedFilesLine}`);
  });

  it("counts the room left after what is already attached: two places, three files", () => {
    const { admitted, refusal } = admitFiles([claim("a.txt"), claim("b.txt"), claim("c.txt")], 2);
    expect(admitted.map((file) => file.name)).toEqual(["a.txt", "b.txt"]);
    expect(refusal).toContain("“c.txt” is more than the 5 files");
  });

  it("lets a refused file leave its place to the next one", () => {
    const { admitted } = admitFiles([claim("a.zip"), claim("b.txt")], 1);
    expect(admitted.map((file) => file.name)).toEqual(["b.txt"]);
  });

  it("refuses a file over 20 MB and a kind that isn't read, with the core's own lines", () => {
    const over = claim("scan.pdf", attachmentLimits.fileBytes + 1);
    const zip = claim("all.zip");
    const { admitted, refusal } = admitFiles([over, zip, claim("fine.txt")], 5);
    expect(admitted.map((file) => file.name)).toEqual(["fine.txt"]);
    expect(refusal).toBe(`${refusalBeforeReading(over)!.replace(` ${acceptedFilesLine}`, "")} ${refusalBeforeReading(zip)}`);
  });

  it("says nothing when nothing is offered", () => {
    expect(admitFiles([], 5)).toEqual({ admitted: [], refusal: null });
  });
});

describe("what pressing a saved file does", () => {
  it("opens only a picture or a PDF, by the ending it is saved under", () => {
    for (const name of ["photo.jpg", "PHOTO.JPEG", "a.png", "b.gif", "c.webp", "report.pdf", "Report.PDF"]) expect(opensWhenPressed(name), name).toBe(true);
  });

  it("never opens a file that would run or load: text, code, a page, a script", () => {
    for (const name of ["notes.txt", "run.command", "setup.bat", "go.ps1", "page.html", "page.htm", "mail.eml", "x.sh", "app.js", "no ending", "photo.png.html", "x.svg"]) expect(opensWhenPressed(name), name).toBe(false);
  });
});

// Review of 0.3, finding 6: "text/plain" on a ".hta" must not make it a text file saved and shown as a document.
describe("which files are read as text", () => {
  it("takes a text file only under a known text ending or name, whatever type its sender said", () => {
    for (const name of ["evil.hta", "evil.command", "evil.scpt", "evil.exe", "evil.lnk", "no-ending"]) {
      for (const mediaType of ["text/plain", "text/html", "application/json", "application/xml"]) expect(kindClaimed({ name, mediaType }), `${name} as ${mediaType}`).toBeNull();
    }
    for (const name of ["notes.txt", "data.json", "mail.eml", "Dockerfile"]) expect(kindClaimed({ name, mediaType: "" }), name).toBe("text");
  });

  it("still reads a known text ending whatever type came with it, and a picture or a PDF by its type", () => {
    expect(kindClaimed({ name: "notes.txt", mediaType: "application/octet-stream" })).toBe("text");
    expect(kindClaimed({ name: "scan", mediaType: "application/pdf" })).toBe("pdf");
    expect(kindClaimed({ name: "photo", mediaType: "image/png" })).toBe("picture");
  });
});

describe("what a person is told when a PDF can't be read to the end (review of 0.3, finding 3)", () => {
  it("says each reason in one plain sentence naming the file, and never adds what is accepted", () => {
    const line = (why: Parameters<typeof pdfGaveUpRefusal>[1]) => refusalLine([pdfGaveUpRefusal("report.pdf", why)]);
    expect(line("too_slow")).toBe("“report.pdf” took too long to read, so hubnx Agent gave up on it.");
    expect(line("too_much_memory")).toBe("“report.pdf” needs more memory than hubnx Agent gives one file, so it can't be read.");
    expect(line("stopped")).toBe("Reading “report.pdf” was stopped.");
  });

  it("allows a picture up to 16,384 pixels a side and 50 megapixels, and says so past them", () => {
    expect(pictureSizeAllowed({ width: 16_384, height: 3_051 })).toBe(true);
    expect(pictureSizeAllowed({ width: 16_385, height: 1 })).toBe(false);
    expect(pictureSizeAllowed({ width: 7_072, height: 7_072 })).toBe(false);
    expect(refusalLine([pictureTooBigRefusal("big.png")])).toBe("“big.png” is too big to open: pictures can be at most 16,384 pixels on a side and 50 megapixels in all.");
  });
});
