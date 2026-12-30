import { once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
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

describe("whether a failed call can have cost anything", () => {
  const tooBusy = { status: 503, field: "code", word: "too_busy" } as const;
  const post = (send: typeof fetch, url = "https://api.example.test/v1/x") => postForStream({ provider: "Test", url, headers: {}, body: {}, signal: undefined, fetch: send, tooBusy });
  const failing = (cause: unknown) => (async () => {
    throw new TypeError("fetch failed", { cause });
  }) as typeof fetch;
  const answering = (status: number, body: string) => (async () => new Response(body, { status })) as typeof fetch;
  const reason = (code: string, syscall?: string) => Object.assign(new Error(code), { code, ...(syscall ? { syscall } : {}) });

  it.each([
    ["its name isn't found", reason("ENOTFOUND", "getaddrinfo")],
    ["there is no network", reason("ENETUNREACH", "connect")],
    ["none of its addresses answers", Object.assign(new AggregateError([reason("ETIMEDOUT", "connect"), reason("ENETUNREACH", "connect")]), { code: "ETIMEDOUT" })],
    ["connecting takes too long", reason("UND_ERR_CONNECT_TIMEOUT")],
    ["a hotel's sign-in page answers in its place", reason("DEPTH_ZERO_SELF_SIGNED_CERT")],
    ["its certificate is for another name", reason("ERR_TLS_CERT_ALTNAME_INVALID")],
    ["its certificate's maker isn't known", reason("UNABLE_TO_GET_ISSUER_CERT_LOCALLY")],
  ])("can't when %s: the request was never sent", async (_when, cause) => {
    await expect(post(failing(cause))).rejects.toMatchObject({ kind: "network", unbilled: true });
  });

  it.each([
    ["was reset", reason("ECONNRESET", "read")],
    ["was closed", reason("UND_ERR_SOCKET")],
    ["was made to one address of two", new AggregateError([reason("ETIMEDOUT", "connect"), reason("ECONNRESET", "read")])],
    ["ended with the server asking for a certificate of ours", reason("ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED")],
    ["failed with no reason given, as in a browser", undefined],
  ])("may when the connection %s", async (_how, cause) => {
    await expect(post(failing(cause))).rejects.toMatchObject({ kind: "network", unbilled: false });
  });

  it.each([401, 402, 404, 413, 429])("can't when the service refuses it with %i", async (status) => {
    await expect(post(answering(status, "no"))).rejects.toMatchObject({ status, unbilled: true });
  });

  it.each([400, 403, 408, 422, 500, 502, 504])("may when the service fails with %i: a model may have run", async (status) => {
    await expect(post(answering(status, "no"))).rejects.toMatchObject({ status, unbilled: false });
  });

  it.each([
    ["a line of text", "upstream connect error or disconnect/reset before headers. reset reason: connection termination"],
    ["a page", "<html><head><title>503 Service Temporarily Unavailable</title></head></html>"],
    ["JSON of its own", '{"message":"Service Unavailable"}'],
    ["an error nobody knows", '{"error":{"message":"upstream reset after forwarding the request"}}'],
    ["its word in another field", '{"error":{"type":"too_busy"}}'],
    ["another service's word", '{"error":{"code":"UNAVAILABLE","status":"UNAVAILABLE"}}'],
    ["a word for the error", '{"error":"upstream closed"}'],
    ["nothing", "null"],
    ["no words at all", ""],
  ])("may when a 503 comes with %s: a gateway may have passed the request on", async (_what, body) => {
    await expect(post(answering(503, body))).rejects.toMatchObject({ kind: "overloaded", status: 503, unbilled: false });
  });

  const ownWords = '{"error":{"message":"Too busy.","code":"too_busy"}}';

  it("can't when the service itself says it's too busy, where its page gives the words", async () => {
    await expect(post(answering(503, ownWords))).rejects.toMatchObject({ kind: "overloaded", unbilled: true });
    await expect(post(answering(500, ownWords))).rejects.toMatchObject({ kind: "overloaded", unbilled: false });
    await expect(postForStream({ provider: "Test", url: "https://api.example.test/v1/x", headers: {}, body: {}, signal: undefined, fetch: answering(503, ownWords) })).rejects.toMatchObject({ kind: "overloaded", unbilled: false });
  });

  it("may whatever a call's second request is told: what the first cost isn't known", async () => {
    for (const send of [failing(reason("ENOTFOUND", "getaddrinfo")), answering(429, "no"), answering(503, ownWords)]) {
      await expect(post(send)).rejects.toMatchObject({ unbilled: true });
      await expect(postForStream({ provider: "Test", url: "https://api.example.test/v1/x", headers: {}, body: {}, signal: undefined, fetch: send, tooBusy, secondOfCall: true })).rejects.toMatchObject({ unbilled: false });
    }
  });

  it("reads the two apart in the reasons this Node gives, on real sockets", async () => {
    let received = 0;
    const server = createServer((socket: Socket) => socket.once("data", () => (received++, socket.resetAndDestroy()))).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/x`;
    await expect(post(fetch, url)).rejects.toMatchObject({ kind: "network", unbilled: false });
    expect(received).toBe(1);
    server.close();
    await once(server, "close");
    await expect(post(fetch, url)).rejects.toMatchObject({ kind: "network", unbilled: true });
  });
});
