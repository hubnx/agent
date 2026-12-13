// A picture sent to an AI that was only tried, and refused (docs/decisions/0.3-features.md › 1): the person is told in
// words, and the conversation goes on without the picture rather than being refused for it every time after.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cannotSeePicturesWords, ModelError, type ModelEvent, type ModelProvider, type ModelRequest, type UserPart, type Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession } from "./session.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-pictures-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage: Usage = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const reply = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "finished", usage }];

/** A service that refuses any request with a picture in it, as one that can't read pictures does, and answers the rest. */
function refusingPictures() {
  const requests: ModelRequest["messages"][] = [];
  const provider: ModelProvider = {
    displayName: "DeepSeek",
    async *stream(request) {
      requests.push(structuredClone(request.messages));
      const pictured = request.messages.some((message) => message.role === "user" && message.content.some((part) => part.type === "image"));
      if (pictured) throw new ModelError({ kind: "bad_request", provider: "DeepSeek", message: "unknown variant `image_url`, expected `text`", status: 400 });
      for (const event of reply("ok")) yield event;
    },
  };
  return { provider, requests };
}

const session = (provider: ModelProvider) =>
  openSession({ dataFolder: folder, sessionKey: "main", provider, route: "deepseek", model: "deepseek-v4", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [], askPerson: async () => "no", grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded" });

const photo: readonly UserPart[] = [{ type: "text", text: "What is this?" }, { type: "image", mediaType: "image/png", base64: "AAAA" }];
const logOf = async () => (await readLog(sessionLogPath(folder, "main"))).events;

describe("a service that was tried with a picture and refused it", () => {
  it("is told as 'This AI can't see pictures', not as a request hubnx Agent got wrong", async () => {
    const { provider } = refusingPictures();
    const ended = await session(provider).send(photo);
    expect(ended).toMatchObject({ kind: "turn_ended", outcome: { ended: "failed" }, notice: cannotSeePicturesWords });
    expect((await logOf()).filter((event) => event.type === "model_call_failed")).toEqual([expect.objectContaining({ kind: "bad_request", refusedPictures: true })]);
  });

  it("leaves the picture out of what is sent next, so words that describe it are answered", async () => {
    const { provider, requests } = refusingPictures();
    const open = session(provider);
    await open.send(photo);
    const second = await open.send([{ type: "text", text: "It's a receipt for $5 of coffee." }]);
    expect(second).toMatchObject({ kind: "turn_ended", outcome: { ended: "replied", text: "ok" }, notice: null });
    const sent = JSON.stringify(requests.at(-1));
    expect(sent).not.toContain('"type":"image"');
    expect(sent).toContain("A picture was here: the AI couldn't see it.");
    // What the person wrote about it is still there.
    expect(sent).toContain("What is this?");
  });

  it("never mistakes another refusal for a picture's: a request without one gets the usual words", async () => {
    const provider: ModelProvider = {
      displayName: "DeepSeek",
      async *stream() {
        throw new ModelError({ kind: "bad_request", provider: "DeepSeek", message: "context length exceeded", status: 400 });
      },
    };
    const ended = await session(provider).send([{ type: "text", text: "Hello" }]);
    expect(ended).toMatchObject({ kind: "turn_ended", notice: expect.stringContaining("DeepSeek refused the request") });
    expect((await logOf()).filter((event) => event.type === "model_call_failed")).toEqual([expect.not.objectContaining({ refusedPictures: true })]);
  });
});
