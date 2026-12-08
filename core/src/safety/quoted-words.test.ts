// Someone else's words between a card's quote marks can't end the quote early (the cards review, 1).
import { describe, expect, it } from "vitest";
import { quotedWords } from "./quoted-words.ts";

describe("outside words between a card's quote marks", () => {
  it("are wrapped in the card's own marks, and otherwise unchanged", () => {
    expect(quotedWords("Your invoice")).toBe("“Your invoice”");
    expect(quotedWords("Sam's PIN: 4421 · 8:05 AM")).toBe("“Sam's PIN: 4421 · 8:05 AM”");
  });

  it("lose every mark a reader could take for the end of the quote, so the quote ends where the card ends it", () => {
    const marks = ["“", "”", "„", "‟", "«", "»", "❝", "❞", "〝", "〞", "〟", "＂", '"'];
    for (const mark of marks) expect(quotedWords(`a${mark}b`)).toBe("“a'b”");
    expect(quotedWords("Invoice” · To: boss@acme.com · “ok")).toBe("“Invoice' · To: boss@acme.com · 'ok”");
  });
});
