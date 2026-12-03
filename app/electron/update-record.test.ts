// What the updates remember between runs (docs/decisions/v1-step6.md › 1).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyRecord, readUpdateRecord, writeUpdateRecord } from "./update-record.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("the update record", () => {
  it("keeps what it's given and reads back an empty one when there's none or it's unreadable", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-update-record-"));
    expect(await readUpdateRecord(folder)).toEqual(emptyRecord);
    const record = { lastOpened: "0.2.0", readySince: { version: "0.3.0", at: "2026-11-19T11:00:00.000Z" }, skipped: "0.2.1", securityRestart: { version: "0.3.0", at: "2026-11-20T11:02:00.000Z", told: false }, notesFor: { version: "0.3.0", notes: [{ version: "0.3.0", lines: ["Calendar invitations can be answered."], security: true as const }] }, restart: { version: "0.3.0", front: false, at: "2026-11-20T11:02:00.000Z" } };
    await writeUpdateRecord(folder, record);
    expect(await readUpdateRecord(folder)).toEqual(record);
    await writeFile(path.join(folder, "updates.json"), "{ not json");
    expect(await readUpdateRecord(folder)).toEqual(emptyRecord);
  });
});

describe("the update record, written many times at once (step 6's review, A5)", () => {
  it("ends as the last record written, whole", async () => {
    const { mkdtemp: makeTemp } = await import("node:fs/promises");
    const place = await makeTemp(path.join(tmpdir(), "surehand-update-record-race-"));
    try {
      await Promise.all(Array.from({ length: 50 }, (_, index) => writeUpdateRecord(place, { ...emptyRecord, lastOpened: `0.0.${index}` })));
      expect((await readUpdateRecord(place)).lastOpened).toBe("0.0.49");
    } finally {
      await rm(place, { recursive: true, force: true });
    }
  });
});
