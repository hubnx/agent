// A data license's credit under the reply, added by code (credits.ts; 2026-11-20: never left to the model).
import { describe, expect, it } from "vitest";
import { withCredits } from "./credits.ts";

const met = "Data from MET Norway (CC BY 4.0)";

describe("credits under a reply", () => {
  it("adds a credit the reply lacks, on a line of its own under it", () => {
    expect(withCredits("Cloudy in Porto today.\n", [met])).toBe(`Cloudy in Porto today.\n\n${met}`);
  });

  it("never says one twice: not when the model wrote it, in any case, nor when two tools owe the same", () => {
    expect(withCredits(`Cloudy in Porto. ${met}.`, [met])).toBe(`Cloudy in Porto. ${met}.`);
    expect(withCredits("Cloudy. data from met norway (cc by 4.0)", [met])).toBe("Cloudy. data from met norway (cc by 4.0)");
    expect(withCredits("Cloudy in Porto and Oslo.", [met, met])).toBe(`Cloudy in Porto and Oslo.\n\n${met}`);
  });

  it("leaves a reply with no words as it is, and a reply that owes nothing", () => {
    expect(withCredits("  ", [met])).toBe("  ");
    expect(withCredits("Hello.", [])).toBe("Hello.");
  });
});
