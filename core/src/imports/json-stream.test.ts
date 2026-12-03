// Reading a JSON list an element at a time (json-stream.ts): the same answers as JSON.parse, whatever the read size.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileChunks, listElements } from "./json-stream.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-json-stream-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function elements(text: string, chunkBytes: number): Promise<unknown[]> {
  const path = join(folder, "list.json");
  await writeFile(path, text);
  const out: unknown[] = [];
  for await (const element of listElements(fileChunks(path, chunkBytes))) out.push(element);
  return out;
}

describe("a JSON list read an element at a time", () => {
  const list = [
    { id: "a", title: "Brackets ] and [ braces } { and commas , in \"quotes\"", parts: ["x", { nested: [1, 2, [3]] }] },
    { id: "b", title: "Ünïcödé 😀 split across reads", text: "back\\slash \\\" end" },
    "a plain string, with a comma",
    42,
    [],
  ];

  it("gives what JSON.parse gives, at any read size", async () => {
    const text = `\ufeff \n${JSON.stringify(list, null, 2)}\n`;
    for (const chunkBytes of [1, 7, 64, 1 << 20]) expect(await elements(text, chunkBytes)).toEqual(list);
  });

  it("counts a broken element as null and goes on", async () => {
    expect(await elements('[{"a": 1}, {"b": }, {"c": 3}]', 5)).toEqual([{ a: 1 }, null, { c: 3 }]);
  });

  it("reads an empty list, and says plainly what isn't a list", async () => {
    expect(await elements("[ ]", 2)).toEqual([]);
    await expect(elements('{"conversations": []}', 4)).rejects.toThrow("it isn't a JSON list");
    await expect(elements('[{"a": 1}, {"b"', 4)).rejects.toThrow("the list ends before its closing bracket");
  });
});
