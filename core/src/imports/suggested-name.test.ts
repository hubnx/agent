// A name the person gave OpenClaw, offered in Settings › Your assistant (v1-step3.md › 3b): read from IDENTITY.md's
// "- Name: …" line; the template's placeholder is no name, and nothing is offered without an OpenClaw folder.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hermesPersona, openClawName } from "./suggested-name.ts";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "surehand-name-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const identity = async (text: string) => {
  await mkdir(join(home, ".openclaw", "workspace"), { recursive: true });
  await writeFile(join(home, ".openclaw", "workspace", "IDENTITY.md"), text);
};

describe("a name from OpenClaw", () => {
  it("reads the name line, bold or plain, and nothing from the untouched template or without a folder", async () => {
    expect(openClawName({}, home)).toBeNull();
    await identity("# IDENTITY.md - Who Am I?\n\n- **Name:**\n  _(pick something you like)_\n- **Emoji:**\n");
    expect(openClawName({}, home)).toBeNull();
    await identity("# IDENTITY.md\n\n- **Name:** Jarvis\n- **Emoji:** 🦞\n");
    expect(openClawName({}, home)).toBe("Jarvis");
    await identity("- Name: Friday (my helper)\n");
    expect(openClawName({}, home)).toBe("Friday");
    // A bullet that only starts with "name" is no name line (step 3's review, core 14).
    await identity("- Named after my dog\n");
    expect(openClawName({}, home)).toBeNull();
  });

  it("offers Hermes's persona, its SOUL.md with any key masked, and nothing without one (v1-step4.md › 4b)", async () => {
    expect(hermesPersona({}, home)).toBeNull();
    await mkdir(join(home, ".hermes"), { recursive: true });
    await writeFile(join(home, ".hermes", "SOUL.md"), "You are calm and kind. My key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ\n");
    const persona = hermesPersona({}, home)!;
    expect(persona.startsWith("You are calm and kind.")).toBe(true);
    expect(persona).not.toContain("sk-ant-api03-abcdefghij");
  });
});

