import { describe, expect, it } from "vitest";
import { bytesUpTo } from "./capped-body.ts";

describe("bytesUpTo", () => {
  it("reads a body within the limit, with or without a declared length", async () => {
    expect(await bytesUpTo(new Response("hello"), 10)).toEqual(Buffer.from("hello"));
    expect(await bytesUpTo(new Response("hello", { headers: { "content-length": "5" } }), 5)).toEqual(Buffer.from("hello"));
  });

  it("refuses a declared length over the limit without reading the body", async () => {
    let read = false;
    // A high-water mark of 0: the stream is pulled only when something reads it.
    const body = new ReadableStream<Uint8Array>({ pull: () => void (read = true) }, { highWaterMark: 0 });
    expect(await bytesUpTo(new Response(body, { headers: { "content-length": "11" } }), 10)).toBe("too_big");
    expect(read).toBe(false);
  });

  it("cuts a body that is longer than it said, as soon as it passes the limit", async () => {
    const sent: number[] = [];
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          sent.push(sent.length);
          controller.enqueue(new Uint8Array(4));
          if (sent.length > 100) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    expect(await bytesUpTo(new Response(body, { headers: { "content-length": "4" } }), 10)).toBe("too_big");
    // Stopped within a few chunks of the limit, not after reading everything it had.
    expect(sent.length).toBeLessThan(10);
  });

  it("says broken for a response with no body and for a connection that fails part-way", async () => {
    expect(await bytesUpTo(new Response(null), 10)).toBe("broken");
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("socket hang up"));
      },
    });
    expect(await bytesUpTo(new Response(failing), 10)).toBe("broken");
  });
});
