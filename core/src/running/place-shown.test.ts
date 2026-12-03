// A folder as a person reads it (the imports' preview, Delete all's sheet): their home as "~".
import { describe, expect, it } from "vitest";
import { placeShown } from "./place-shown.ts";

describe("a folder as a person reads it", () => {
  it("writes the home folder as ~, and leaves any other folder whole", () => {
    expect(placeShown("/Users/sam/hubnx Agent", "/Users/sam")).toBe("~/hubnx Agent");
    expect(placeShown("/Users/sam", "/Users/sam")).toBe("~");
    expect(placeShown("/Users/samuel/hubnx Agent", "/Users/sam")).toBe("/Users/samuel/hubnx Agent");
  });
});
