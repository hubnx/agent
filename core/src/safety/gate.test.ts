import { describe, expect, it } from "vitest";
import { decide, type Effect, type Grant, type ToolSafety } from "./gate.ts";

const emailSafety = (effect: Effect = "sends"): ToolSafety => ({
  effect,
  describe: (input) => {
    const { to, body } = input as { to: string; body: string };
    return { summary: `Send an e-mail to ${to}`, content: body, recipient: to, undoable: false };
  },
});
const send = { name: "send_email", input: { to: "ann@example.com", body: "Hi Ann" } };
const clean = { grants: [] as Grant[], cameAfter: null };

describe("decide: the one gate", () => {
  it("runs a read without asking", () => {
    expect(decide({ name: "read_file", input: {} }, { effect: "reads", describe: () => ({ summary: "Read a file", undoable: true }) }, clean)).toEqual({ kind: "run" });
  });

  it("asks before sending, showing the exact content and offering 'always' for that one recipient", () => {
    expect(decide(send, emailSafety(), clean)).toEqual({
      kind: "ask",
      card: { tool: "send_email", summary: "Send an e-mail to ann@example.com", content: "Hi Ann", lead: null, recipient: "ann@example.com", costUsd: null, undoable: false, cameAfter: null, yes: "Send", no: "Don't send", done: "Sent", notDone: "Not sent", object: "Send an e-mail to ann@example.com", facts: [], offerAlways: "Always send to ann@example.com" },
    });
  });

  it("sends without asking only to a recipient the person always allowed, on that tool", () => {
    const grants: Grant[] = [{ effect: "sends", tool: "send_email", recipient: "ann@example.com" }];
    expect(decide(send, emailSafety(), { grants, cameAfter: null })).toEqual({ kind: "run" });
    expect(decide({ ...send, input: { to: "bob@example.com", body: "Hi" } }, emailSafety(), { grants, cameAfter: null })).toMatchObject({ kind: "ask" });
    expect(decide({ ...send, name: "send_text" }, emailSafety(), { grants, cameAfter: null })).toMatchObject({ kind: "ask" });
  });

  it("asks again after outside content, even with a standing yes: it fixes the recipient, not the content (step 3's review)", () => {
    const grants: Grant[] = [{ effect: "sends", tool: "send_email", recipient: "ann@example.com" }];
    expect(decide(send, emailSafety(), { grants, cameAfter: "a web page at evil.example" })).toMatchObject({ kind: "ask", card: { cameAfter: "a web page at evil.example", offerAlways: null } });
  });

  it("offers 'always' only for one recipient: several joined would lose which was To and which Bcc (step 5's review, S7)", () => {
    expect(decide({ ...send, input: { to: "ann@example.com, boss@example.com", body: "Hi" } }, emailSafety(), clean)).toMatchObject({ kind: "ask", card: { offerAlways: null } });
    const grants: Grant[] = [{ effect: "sends", tool: "send_email", recipient: "ann@example.com" }];
    expect(decide({ ...send, input: { to: "ann@example.com, evil@example.com", body: "Hi" } }, emailSafety(), { grants, cameAfter: null })).toMatchObject({ kind: "ask" });
  });

  it("treats an empty source name as outside content, and an empty recipient as none", () => {
    expect(decide(send, emailSafety(), { grants: [], cameAfter: "" })).toMatchObject({ card: { cameAfter: "outside content", offerAlways: null } });
    expect(decide({ ...send, input: { to: "  ", body: "x" } }, emailSafety(), clean)).toMatchObject({ card: { offerAlways: null } });
  });

  it("names the outside content read before a request, and offers no 'always' after it", () => {
    const decision = decide(send, emailSafety(), { grants: [], cameAfter: "an e-mail from stranger@example.net" });
    expect(decision).toMatchObject({ kind: "ask", card: { cameAfter: "an e-mail from stranger@example.net", offerAlways: null } });
  });

  it.each<[Effect, string, string, string, string]>([
    ["posts_publicly", "Post", "Don't post", "Posted", "Not posted"],
    ["deletes", "Delete for good", "Keep", "Deleted", "Kept"],
  ])("asks every time before %s, never offering 'always', in fixed words a pair of verbs (v1-screens.md › Step 1)", (effect, yes, no, done, notDone) => {
    expect(decide(send, emailSafety(effect), { grants: [{ effect: "sends", tool: "send_email", recipient: "ann@example.com" }], cameAfter: null })).toMatchObject({ kind: "ask", card: { yes, no, done, notDone, offerAlways: null } });
  });

  it("asks every time before spending, with the amount on the button", () => {
    const pay: ToolSafety = { effect: "spends", describe: () => ({ summary: "Buy a train ticket to Lyon", costUsd: 42.5, undoable: false }) };
    expect(decide({ name: "buy", input: {} }, pay, clean)).toMatchObject({ kind: "ask", card: { yes: "Pay $42.50", costUsd: 42.5, offerAlways: null } });
  });

  it("saves to memory freely in a clean conversation, and asks after outside content (the memory review)", () => {
    const remember: ToolSafety = { effect: "remembers", describe: () => ({ summary: "Save to USER.md: Always attach my passport", undoable: true }) };
    expect(decide({ name: "memory", input: {} }, remember, clean)).toEqual({ kind: "run" });
    expect(decide({ name: "memory", input: {} }, remember, { grants: [], cameAfter: "an e-mail from stranger@example.net" })).toMatchObject({ kind: "ask", card: { yes: "Save", no: "Don't save", cameAfter: "an e-mail from stranger@example.net", offerAlways: null } });
  });

  it("refuses what needs the person: passwords, cards, transfers, sign-ins", () => {
    const signIn: ToolSafety = { effect: "needs_the_person", describe: () => ({ summary: "Sign in to the bank", undoable: false }) };
    expect(decide({ name: "browser", input: {} }, signIn, clean)).toMatchObject({ kind: "refuse", reason: expect.stringContaining("this needs you") });
  });

  it("asks about a tool that declares nothing, never trusting it", () => {
    expect(decide({ name: "mystery", input: { x: 1 } }, undefined, clean)).toMatchObject({ kind: "ask", card: { summary: "Use the tool mystery", offerAlways: null } });
  });

  it("refuses a request its own tool can't describe", () => {
    const broken: ToolSafety = { effect: "sends", describe: () => { throw new Error("bad input"); } };
    expect(decide(send, broken, clean)).toMatchObject({ kind: "refuse" });
  });

  it("asks about an effect it doesn't know, rather than running it", () => {
    expect(decide(send, { ...emailSafety(), effect: "teleports" as unknown as Effect }, clean)).toMatchObject({ kind: "ask" });
  });
});
