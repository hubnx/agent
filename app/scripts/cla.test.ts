// The contributor license agreement's rules (cla.ts): what signs, who's exempt, who still has to sign.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { askComment, exemptFrom, signingSentence, signs, unsigned, withSignature, type Signatures } from "./cla.ts";

const none: Signatures = { signed: [] };
const exempt = { bots: ["dependabot[bot]"], corporate: [{ login: "acme-dev", id: 2 }] };
const nobodyWrites = () => false;

describe("the CLA", () => {
  it("signs only on the sentence itself, spacing aside: never on a comment that quotes or questions it", () => {
    expect(signs(signingSentence)).toBe(true);
    expect(signs(`  ${signingSentence}\n`)).toBe(true);
    expect(signs(`> ${signingSentence}`)).toBe(false);
    expect(signs(`${signingSentence} But I have a question.`)).toBe(false);
    expect(signs("i have read the cla and i agree to it.")).toBe(false);
  });

  it("asks everyone who hasn't signed, by login or by the address a commit isn't linked to an account with", () => {
    const authors = [{ login: "sam", id: 7, email: "sam@example.com" }, { login: null, id: null, email: "anon@example.com" }, { login: "sam", id: 7, email: "sam@example.com" }];
    expect(unsigned(authors, none, exempt, nobodyWrites)).toEqual(["@sam", "anon@example.com (a commit not linked to a GitHub account)"]);
  });

  it("exempts by the explicit list (bots, a company's people with its Corporate CLA on file) and write access, never by guessing from a name", () => {
    const authors = [{ login: "dependabot[bot]", id: 1, email: "x" }, { login: "acme-dev", id: 2, email: "y" }, { login: "maintainer", id: 3, email: "z" }, { login: "other[bot]", id: 4, email: "w" }];
    expect(unsigned(authors, none, exempt, (login) => login === "maintainer")).toEqual(["@other[bot]"]);
  });

  it("covers a company's people by account id: a covered member who renamed still counts, a new owner of a let-go login doesn't", () => {
    expect(unsigned([{ login: "acme-dev-renamed", id: 2, email: "x" }], none, exempt, nobodyWrites)).toEqual([]);
    expect(unsigned([{ login: "acme-dev", id: 9, email: "y" }], none, exempt, nobodyWrites)).toEqual(["@acme-dev"]);
  });

  it("reads the repo's exempt list, and refuses loudly a covered person written without an account id", () => {
    expect(exemptFrom(JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", ".github", "cla-exempt.json"), "utf8"))).bots).toContain("dependabot[bot]");
    expect(() => exemptFrom({ bots: [], corporate: ["acme-dev"] })).toThrow("CLA_EXEMPT_INVALID");
    expect(() => exemptFrom({ bots: [], corporate: [{ login: "acme-dev" }] })).toThrow("CLA_EXEMPT_INVALID");
  });

  it("counts a signature once per account, whatever the login's case", () => {
    const one = withSignature(none, { login: "Sam", id: 7, signedAt: "2026-12-03T10:00:00Z", comment: "c", pullRequest: 1 });
    expect(withSignature(one, { login: "Sam", id: 7, signedAt: "2026-12-04T10:00:00Z", comment: "d", pullRequest: 2 })).toBe(one);
    expect(unsigned([{ login: "sam", id: 7, email: "x" }], one, exempt, nobodyWrites)).toEqual([]);
  });

  it("counts a signature by account id: a renamed login stays signed, and someone who takes over a let-go login hasn't signed", () => {
    const signed = withSignature(none, { login: "sam", id: 7, signedAt: "2026-12-03T10:00:00Z", comment: "c", pullRequest: 1 });
    expect(unsigned([{ login: "sam-renamed", id: 7, email: "x" }], signed, exempt, nobodyWrites)).toEqual([]);
    expect(unsigned([{ login: "sam", id: 8, email: "y" }], signed, exempt, nobodyWrites)).toEqual(["@sam"]);
  });

  it("asks in one friendly, clear line, with the sentence to post", () => {
    expect(askComment).toContain(`Thanks for this! Before it can be merged, please post this comment once: ${signingSentence}`);
  });
});
