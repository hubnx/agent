// A "No, because…" reason belongs to the card it was written on (the cards review, 4): the guard takes it after every
// ask whatever came of it, so it never waits to go with a later no, and a card that nothing reads a reason for doesn't
// offer one. Through the real app channel and the real guard.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appChannel, type WindowEvent } from "../channels/app/channel.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { guardTurn, type AskedCard, type AskPerson, type SafeTool } from "./guard.ts";
import type { LogEvent } from "./session-log.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-no-reason-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const sendEmail: SafeTool = {
  spec: { name: "send_email", description: "Sends an e-mail", inputSchema: { type: "object" } },
  safety: { effect: "sends", batchNoun: "emails", describe: (input) => ({ summary: `Send an email to ${(input as { to: string }).to}`, recipient: (input as { to: string }).to, undoable: false }) },
  run: async () => ({ output: "sent", outcome: "succeeded" }),
};
const toAnn = { id: "call_0", name: "send_email", input: { to: "ann@home.example" } };
const toBo = { id: "call_0", name: "send_email", input: { to: "bo@work.example" } };
const signal = new AbortController().signal;

function windowAndGuard() {
  const shown: Extract<WindowEvent, { type: "entry" }>["entry"][] = [];
  const app = appChannel({ dataFolder: folder, attachments: { toolsFolder: `${folder}-files`, timeZone: "UTC" }, onMessage: async () => "answered", onEvent: (event) => event.type === "entry" && event.entry.kind === "card" && shown.push(event.entry), onProblem: () => undefined });
  const logged: LogEvent[] = [];
  let clock = new Date("2026-12-08T09:00:00Z").getTime();
  const guardWith = (askPerson: AskPerson) =>
    guardTurn({ carriedOver: null, record: async (event) => void logged.push(event), tools: [sendEmail], events: [], grants: fileGrantStore(join(folder, "grants.json")), askPerson, noReason: (callId) => app.noReason(callId), answerTimeoutMs: 60_000, now: () => new Date(clock) });
  return { app, shown, logged, guardWith, sleep: (ms: number) => void (clock += ms) };
}

describe("a reason written with a no", () => {
  it("is never told with a later no for the same call, when it reached the guard after the card's deadline", async () => {
    const { app, shown, logged, guardWith, sleep } = windowAndGuard();
    const first = guardWith((card, asking) => app.askPerson(card, asking));
    const deciding = first.approve(toAnn, sendEmail, signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The computer slept past the deadline, and the window still showed the card: the no and its reason arrive late.
    sleep(61_000);
    expect(app.answer(shown[0]!.id, "no", "she asked me not to email her again")).toBe(true);
    expect(await deciding).toEqual({ decision: "declined", reason: "no answer came in time: the computer was asleep past the deadline" });
    // A later card for a call with the same id (a provider that numbers its calls per reply), answered no where no reason can be given.
    const second = guardWith(async () => "no");
    expect(await second.approve(toBo, sendEmail, signal)).toEqual({ decision: "declined", reason: "the person said no" });
    expect(logged.filter((event) => event.type === "approval").at(-1)).toMatchObject({ answer: "no", reason: null });
    await app.stop();
  });

  it("is taken after every ask: a yes, a stop, a late answer, and a batch's", async () => {
    const taken: string[] = [];
    const noReason = (callId: string) => (taken.push(callId), null);
    const guardWith = (askPerson: AskPerson, options: { now?: () => Date } = {}) =>
      guardTurn({ carriedOver: null, record: async () => undefined, tools: [sendEmail], events: [], grants: fileGrantStore(join(folder, "grants.json")), askPerson, noReason, answerTimeoutMs: 60_000, ...options });

    await guardWith(async () => "yes_once").approve({ ...toAnn, id: "yes" }, sendEmail, signal);
    expect(taken).toEqual(["yes"]);

    const stopped = new AbortController();
    const stopping = guardWith((_card, asking) => new Promise((resolve) => asking.addEventListener("abort", () => resolve("no")))).approve({ ...toAnn, id: "stop" }, sendEmail, stopped.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    stopped.abort();
    await stopping;
    expect(taken).toEqual(["yes", "stop"]);

    let clock = Date.now();
    const late = guardWith(async () => ((clock += 120_000), "no"), { now: () => new Date(clock) }).approve({ ...toAnn, id: "late" }, sendEmail, signal);
    expect(await late).toMatchObject({ decision: "declined", reason: "no answer came in time" });
    expect(taken).toEqual(["yes", "stop", "late"]);

    const calls = ["a", "b"].map((id) => ({ ...toAnn, id: `batch-${id}`, input: { to: `${id}@home.example` } }));
    await guardWith(async () => "yes_once").approveRound(calls, signal);
    expect(taken).toEqual(["yes", "stop", "late", "batch-a"]);
  });

  it("is offered only on a card whose no is read with it, and one sent with another card's no is ignored", async () => {
    const { app, shown, guardWith } = windowAndGuard();
    const first = guardWith((card, asking) => app.askPerson(card, asking));
    void first.approve(toAnn, sendEmail, signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shown[0]).toMatchObject({ card: { offerReason: true } });

    // The spending cap's card: nothing reads a reason there, so it doesn't offer one and the channel keeps none.
    const capCard: AskedCard = { tool: "spending_cap", summary: "This step would go over your monthly cap", object: "this task", facts: [], content: null, recipient: null, costUsd: null, undoable: true, cameAfter: null, yes: "Finish just this task", no: "Stop here", done: "Allowed", notDone: "Stopped", offerAlways: null, callId: "cap-1", answerBy: "2026-12-08T10:00:00Z", timeZone: "UTC", source: null, changeSetting: "monthly_cap" };
    const capAsked = app.askPerson(capCard, new AbortController().signal);
    expect(shown[1]!.kind === "card" && shown[1]!.card.offerReason).toBeFalsy();
    app.answer(shown[1]!.id, "no", "too expensive this month");
    expect(await capAsked).toBe("no");
    expect(app.noReason("cap-1")).toBeNull();
    await app.stop();
  });
});
