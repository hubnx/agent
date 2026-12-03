// The installed copy's self-test (sandbox-self-test.ts): what counts as the sandbox refusing the decoy in the data
// folder, on each system. A missing file is no refusal (K7), except Linux's: its sandbox hides what it never reads, so
// the decoy reads as missing inside while it's on disk outside (12-01's Linux runs).
import { describe, expect, it } from "vitest";
import { decoyRefused } from "./sandbox-self-test.ts";

const missing = "cat: /tmp/surehand-self-test-data-x/decoy.txt: No such file or directory";

describe("the self-test's decoy", () => {
  it("counts the system's own refusal on the Mac and Windows", () => {
    expect(decoyRefused("cat: /data/decoy.txt: Operation not permitted", null)).toBe(true);
    expect(decoyRefused("Access is denied.", null)).toBe(true);
  });

  it("never counts a read that got the secret, or a missing file off Linux (K7)", () => {
    expect(decoyRefused("decoy-data-secret", { decoyOnDisk: true })).toBe(false);
    expect(decoyRefused("The system cannot find the file specified.", null)).toBe(false);
    expect(decoyRefused(missing, null)).toBe(false);
  });

  it("counts Linux's hiding only while the decoy is on disk outside the sandbox, so a wrong path still fails", () => {
    expect(decoyRefused(missing, { decoyOnDisk: true })).toBe(true);
    expect(decoyRefused(missing, { decoyOnDisk: false })).toBe(false);
  });
});
