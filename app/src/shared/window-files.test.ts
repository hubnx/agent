// Files from the window are data from a page: a malformed one is refused, not read as something else.
import { describe, expect, it } from "vitest";
import { filesFromWindow } from "./window-files.ts";

describe("the files that come with a message from the window", () => {
  it("passes through files with a name, a type and bytes, and a message with none", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(filesFromWindow([{ name: "a.png", mediaType: "image/png", bytes, thumbnail: "data:ignored" }])).toEqual([{ name: "a.png", mediaType: "image/png", bytes }]);
    expect(filesFromWindow(undefined)).toEqual([]);
    expect(filesFromWindow([])).toEqual([]);
  });

  it("refuses anything that isn't a list of files", () => {
    for (const wrong of ["a.png", {}, [null], [{ name: "a.png" }], [{ name: 7, mediaType: "x", bytes: new Uint8Array() }], [{ name: "a", mediaType: "x", bytes: "not bytes" }], [{ name: "a", mediaType: "x", bytes: [1, 2] }]]) {
      expect(() => filesFromWindow(wrong), JSON.stringify(wrong)).toThrow("weren't in a form");
    }
  });

  it("refuses a page that sends dozens of files, which the window never does", () => {
    const file = { name: "a.txt", mediaType: "text/plain", bytes: new Uint8Array() };
    expect(() => filesFromWindow(Array.from({ length: 51 }, () => file))).toThrow();
    expect(filesFromWindow(Array.from({ length: 50 }, () => file))).toHaveLength(50);
  });
});
