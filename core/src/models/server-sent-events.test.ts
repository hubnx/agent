import { describe, expect, it } from "vitest";
import { readServerSentEvents, type ServerSentEvent } from "./server-sent-events.ts";

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  return streamOfChunks(chunks);
}

function streamOfChunks(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<ServerSentEvent[]> {
  const events: ServerSentEvent[] = [];
  for await (const event of readServerSentEvents(stream)) events.push(event);
  return events;
}

describe("readServerSentEvents", () => {
  it("yields one event per blank-line-separated block", async () => {
    expect(await collect(streamOf("data: one\n\ndata: two\n\n"))).toEqual([
      { event: null, data: "one" },
      { event: null, data: "two" },
    ]);
  });

  it("joins an event split across network chunks, even mid-line", async () => {
    expect(await collect(streamOf('data: {"a"', ':1}\n', "\n"))).toEqual([{ event: null, data: '{"a":1}' }]);
  });

  it("handles \\r\\n line ends, including one split between chunks", async () => {
    expect(await collect(streamOf("data: x\r", "\n\r\n"))).toEqual([{ event: null, data: "x" }]);
  });

  it("keeps the event name (Anthropic sends one per event)", async () => {
    expect(await collect(streamOf("event: message_stop\ndata: {}\n\n"))).toEqual([{ event: "message_stop", data: "{}" }]);
  });

  it("joins several data lines with newlines and skips comments", async () => {
    expect(await collect(streamOf(": keep-alive\ndata: a\ndata: b\n\n"))).toEqual([{ event: null, data: "a\nb" }]);
  });

  it("strips exactly one space after the colon", async () => {
    expect(await collect(streamOf("data:  two spaces\n\n"))).toEqual([{ event: null, data: " two spaces" }]);
  });

  it("reads a long line sent one character at a time in linear time", async () => {
    const payload = "x".repeat(200_000);
    const started = performance.now();
    const events = await collect(streamOfChunks(`data: ${payload}\n\n`.split("")));
    expect(events).toEqual([{ event: null, data: payload }]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("yields a last event the stream ended without a blank line after", async () => {
    expect(await collect(streamOf("data: last"))).toEqual([{ event: null, data: "last" }]);
  });
});
