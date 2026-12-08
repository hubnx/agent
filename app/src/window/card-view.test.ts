// What Escape does on a waiting card (the cards review, 5). The box itself is proved in the real app by
// scripts/check-window.ts; this is the rule it follows.
import { describe, expect, it } from "vitest";
import { escapeEffect } from "./card-view.ts";

describe("Escape on a waiting card", () => {
  it("closes the open reason box and answers nothing, so the words written there are neither sent as a plain no nor lost", () => {
    expect(escapeEffect("open")).toBe("close_the_reason_box");
  });

  it("is the card's no when no box is open, as before", () => {
    expect(escapeEffect("closed")).toBe("say_no");
  });
});
