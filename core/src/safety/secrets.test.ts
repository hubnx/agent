import { describe, expect, it } from "vitest";
import { macKeychain, type CommandRunner } from "./secrets.ts";

/** A stand-in for `security`, keeping items in memory and recording each command and its input. */
function fakeSecurity() {
  const items = new Map<string, string>();
  const calls: { args: readonly string[]; stdin: string }[] = [];
  const run: CommandRunner = async (_command, args, stdin) => {
    calls.push({ args, stdin });
    if (args[0] === "-i") {
      // The interactive command stream: `add-generic-password -U -s <service> -a <name> -X <hex>`.
      const words = stdin.trim().split(" ");
      const field = (flag: string) => words[words.indexOf(flag) + 1]!;
      items.set(`${field("-s")}/${field("-a")}`, Buffer.from(field("-X"), "hex").toString("utf8"));
      return { code: 0, stdout: "", stderr: "" };
    }
    const key = `${args[args.indexOf("-s") + 1]}/${args[args.indexOf("-a") + 1]}`;
    switch (args[0]) {
      case "find-generic-password":
        return items.has(key) ? { code: 0, stdout: `${items.get(key)}\n`, stderr: "" } : { code: 44, stdout: "", stderr: "not found" };
      case "delete-generic-password":
        return items.delete(key) ? { code: 0, stdout: "", stderr: "" } : { code: 44, stdout: "", stderr: "not found" };
      default:
        return { code: 1, stdout: "", stderr: "unknown" };
    }
  };
  return { run, calls };
}

describe("macKeychain", () => {
  it("keeps a key and reads it back, never in a command line and never in plain text on stdin", async () => {
    const security = fakeSecurity();
    const keychain = macKeychain({ run: security.run });
    await keychain.set("anthropic-key", "sk-ant-secret");
    expect(await keychain.get("anthropic-key")).toBe("sk-ant-secret");
    for (const call of security.calls) expect(`${call.args.join(" ")} ${call.stdin}`).not.toContain("sk-ant-secret");
  });

  it("keeps a key longer than the 128 characters `-w`'s prompt would cut it to", async () => {
    const keychain = macKeychain({ run: fakeSecurity().run });
    const long = `sk-proj-${"x".repeat(290)}END`;
    await keychain.set("openai-key", long);
    expect(await keychain.get("openai-key")).toBe(long);
  });

  it("refuses a value too long for one command line, before writing anything (the second review)", async () => {
    const security = fakeSecurity();
    const keychain = macKeychain({ run: security.run });
    await expect(keychain.set("chatgpt-sign-in", "x".repeat(2_100))).rejects.toThrow("too long for one keychain item");
    expect(security.calls).toHaveLength(0);
  });

  it("masks hex that `security` echoes back in an error", async () => {
    const keychain = macKeychain({ run: async () => ({ code: 0, stdout: "", stderr: 'security: unknown command "736b2d70726f6a2d7365637265747461696c"' }) });
    await expect(keychain.set("k", "v")).rejects.toThrow("[hidden]");
    await expect(keychain.set("k", "v")).rejects.not.toThrow("736b2d70726f6a");
  });

  it("refuses a name that could start another command in the keychain's command stream", async () => {
    const keychain = macKeychain({ run: fakeSecurity().run });
    await expect(keychain.set("a b", "v")).rejects.toThrow("letters, digits");
    await expect(keychain.set("x\ndelete-keychain", "v")).rejects.toThrow("letters, digits");
  });

  it("reads a missing key as none, and deleting one that isn't there is fine", async () => {
    const keychain = macKeychain({ run: fakeSecurity().run });
    expect(await keychain.get("nothing")).toBeNull();
    await expect(keychain.delete("nothing")).resolves.toBeUndefined();
  });

  it("refuses anything but printable plain text, which `security` would read back as hex (the third review)", async () => {
    const keychain = macKeychain({ run: fakeSecurity().run });
    for (const value of ["two\nlines", "tab\there", "pässwort", "key🔑"]) await expect(keychain.set("k", value)).rejects.toThrow("printable plain text");
  });

  it("says why when the keychain refuses, without the value, even when `security -i` exits 0", async () => {
    const keychain = macKeychain({ run: async () => ({ code: 0, stdout: "", stderr: "security: User interaction is not allowed." }) });
    await expect(keychain.set("k", "sk-secret")).rejects.toThrow("User interaction is not allowed.");
    await expect(keychain.set("k", "sk-secret")).rejects.not.toThrow("sk-secret");
  });
});
