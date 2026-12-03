import { describe, expect, it } from "vitest";
import { postForStream, readJsonEvents } from "./http.ts";

/** A reply stream that records whether it was canceled. */
function trackedStream(events: string[]) {
  const state = { cancelled: false };
  const encoder = new TextEncoder();
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent < events.length) controller.enqueue(encoder.encode(events[sent++]));
      // Never closes on its own: a reply still streaming.
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;

describe("readJsonEvents", () => {
  it("cancels the reply when the reader stops early, so it doesn't keep streaming and billing", async () => {
    const { body, state } = trackedStream([event({ n: 1 }), event({ n: 2 })]);
    for await (const _ of readJsonEvents("Test", body, undefined)) break;
    expect(state.cancelled).toBe(true);
  });

  it("cancels the reply when the provider reading it throws", async () => {
    const { body, state } = trackedStream([event({ n: 1 })]);
    await expect(
      (async () => {
        for await (const _ of readJsonEvents("Test", body, undefined)) throw new Error("a provider found a bad event");
      })(),
    ).rejects.toThrow("bad event");
    expect(state.cancelled).toBe(true);
  });
});

describe("postForStream", () => {
  it("refuses to follow a redirect, which would carry the key to another host", async () => {
    let seenRedirectOption: RequestInit["redirect"];
    const send = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenRedirectOption = init?.redirect;
      throw new TypeError("fetch failed: redirect mode is set to error");
    }) as typeof fetch;
    await expect(postForStream({ provider: "Test", url: "https://api.example.test/v1/x", headers: { "x-api-key": "sk-secret" }, body: {}, signal: undefined, fetch: send })).rejects.toMatchObject({
      kind: "network",
    });
    expect(seenRedirectOption).toBe("error");
  });
});
