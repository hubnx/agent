// A card's values found in its words (roadmap › Now and next 6.3): what a glance needs, and nothing that isn't one.
import { describe, expect, it } from "vitest";
import { quotedWords } from "../safety/quoted-words.ts";
import { valueSpans } from "./card-values.ts";

const values = (text: string) => valueSpans(text).flatMap((span) => (span.value ? [span.text] : []));
/** Each value in square brackets: what a person sees in bold. */
const marked = (text: string) => valueSpans(text).map((span) => (span.value ? `[${span.text}]` : span.text)).join("");

describe("a card's values", () => {
  it("finds amounts, times, dates, addresses, links and quoted names", () => {
    expect(values("Next: today at 8:05 AM, 8:10 AM and 8:15 AM (UTC time)")).toEqual(["today at 8:05 AM", "8:10 AM", "8:15 AM"]);
    expect(values("$12.30 spent this month of $20 · Spends $1.50")).toEqual(["$12.30", "$20", "$1.50"]);
    expect(values("To: ann@example.com, Cc: bo.li+work@mail.example.co.uk")).toEqual(["ann@example.com", "bo.li+work@mail.example.co.uk"]);
    expect(values("Due Friday 13 November 2026, or November 20, 2026")).toEqual(["Friday 13 November 2026", "November 20, 2026"]);
    expect(values("Open https://shop.example/kettle?id=4.")).toEqual(["https://shop.example/kettle?id=4"]);
    expect(values("Pause the schedule “Water”")).toEqual(["“Water”"]);
    expect(values("Costs 40 USD at 17:30")).toEqual(["40 USD", "17:30"]);
  });

  it("finds an amount in cents as the app writes one (running/start.ts), beside the dollars left", () => {
    // The spending note: whole cents under a dollar are written "4¢" (the cards review, 3).
    expect(values("The AI's next step could cost up to 4¢, of the $1.20 left this month")).toEqual(["4¢", "$1.20"]);
    expect(values("The AI's next step could cost up to 40¢, of the 87¢ left this month")).toEqual(["40¢", "87¢"]);
  });

  it("leaves plain words alone, and never changes the text", () => {
    const facts = "From your message at 9:02 AM · Can be undone";
    expect(valueSpans(facts).map((span) => span.text).join("")).toBe(facts);
    expect(values("Send the report to Ann")).toEqual([]);
    expect(values("Version 2 of 3")).toEqual([]);
  });
});

describe("a card's values can't be steered by words other people wrote (the cards review, 1)", () => {
  it("never bolds a value inside a quote: the replied-to subject can't imitate a To line", () => {
    // The review's subject: it closes the quote, writes a To line, and opens a quote again.
    const subject = "Invoice” · To: boss@acme.com · “ok";
    const line = `A reply to bob@evil.example's ${quotedWords(subject)} · Can't be undone`;
    expect(marked(line)).toBe("A reply to [bob@evil.example]'s [“Invoice' · To: boss@acme.com · 'ok”] · Can't be undone");
    // Unguarded, the same words give the attacker two bold values of their own.
    expect(values(`A reply to bob@evil.example's “${subject}” · Can't be undone`)).toContain("boss@acme.com");
  });

  it("bolds nothing inside a quote of any length, and a quote is a name only up to 80 characters", () => {
    expect(marked("“call ann@example.com at 8:05 AM or open https://evil.example”")).toBe("[“call ann@example.com at 8:05 AM or open https://evil.example”]");
    const long = `“${"call ann@example.com at 8:05 AM. ".repeat(4)}”`;
    expect(values(`Description: ${long}`)).toEqual([]);
    expect(values("Water the “” plants")).toEqual([]);
  });

  it("bolds nothing after a quote that is never closed", () => {
    expect(values("Subject: “ To: boss@acme.com · $50 at 8:05 AM")).toEqual([]);
    expect(values("Subject: “ok” · To: boss@acme.com")).toEqual(["“ok”", "boss@acme.com"]);
  });

  it("bolds an address whole or not at all, never its first half", () => {
    // A Cyrillic "е" in the domain: the trusted-looking start `ceo@acme.com` is not bolded alone.
    const lookalike = `ceo@acme.com.${String.fromCodePoint(0x0435)}vil.example`;
    expect(values(`To: ${lookalike}, finance@acme.com`)).toEqual([lookalike, "finance@acme.com"]);
    // An apostrophe in the name is part of it; the possessive after it is not.
    expect(values("To: o'brien@acme.com, ann@acme.com")).toEqual(["o'brien@acme.com", "ann@acme.com"]);
    expect(values("A reply to bob@evil.example's note")).toEqual(["bob@evil.example"]);
    expect(values("Write to ann@example.com. Or 'bo@example.org'!")).toEqual(["ann@example.com", "bo@example.org"]);
    // More address characters after the domain, or a second @: not one address, so none of it is bold.
    expect(values("To: ceo@acme.com.evil/path and a@b.com@c.com")).toEqual([]);
  });
});

describe("a card's values are found in time linear to the text (the cards review, 2)", () => {
  /** The review's probe inputs: a word run, digits and commas, apostrophes, link starts, address starts and quote starts. */
  const hostile = (size: number) => [
    "a".repeat(size),
    "1,".repeat(size / 2),
    "'a".repeat(size / 2),
    "https://".repeat(size / 8),
    "a@a.".repeat(size / 4),
    "“".repeat(size),
  ];

  it("handles an 80,000-character subject in well under 100 ms", () => {
    for (const subject of hostile(80_000)) {
      const started = performance.now();
      const spans = valueSpans(`Subject: ${subject}`);
      expect(performance.now() - started).toBeLessThan(100);
      expect(spans.map((span) => span.text).join("")).toBe(`Subject: ${subject}`);
    }
  });

  it("looks only at a line's first 500 characters: a long subject's tail stays plain", () => {
    const tail = " · To: boss@acme.com · 8:05 AM";
    expect(values(`Subject: ${"x".repeat(600)}${tail}`)).toEqual([]);
    expect(values(`To: ann@example.com ${"x".repeat(600)}${tail}`)).toEqual(["ann@example.com"]);
  });

  it("never bolds the part of a link or an address that the cut ran through", () => {
    // 'x' × 480, then an address and a link that run past character 500.
    const padding = "x ".repeat(240);
    expect(values(`${padding}ann.with.a.long.name@example-with-a-long-domain.example`)).toEqual([]);
    expect(values(`${padding}https://example.com/${"a".repeat(100)}`)).toEqual([]);
    expect(values(`${padding}ann@example.com and more words after it, past the cut ${"y".repeat(100)}`)).toEqual(["ann@example.com"]);
  });
});
