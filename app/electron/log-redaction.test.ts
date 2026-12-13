// What "Send the log" sends (docs/decisions/v1-step8.md › 2): nothing personal, shown exactly as it will go.
import { describe, expect, it } from "vitest";
import { redactLog } from "./log-redaction.ts";
import { fakeDiscordToken } from "@surehand/core/testing/discord";

describe("the log as it's sent", () => {
  it("keeps only hubnx Agent's own event lines, never what anyone said, quoted or not (decided 2026-11-18)", () => {
    const log = [
      "2026-12-03T10:00:00Z surehand_turn_failed: the model answered 400 {\"error\":{\"code\":\"invalid_request\",\"message\":\"Remind me to water the plants every hour\"}}",
      "You: Remind me to water the plants every hour",
      "2026-12-03T10:00:01Z surehand_problem: hubnx Agent couldn't read “Remind me to water the plants every hour” again",
      "    at Object.<anonymous> (/Users/sam/app.js:1:1)",
    ].join("\n");
    const sent = redactLog(log, "/Users/sam");
    expect(sent).not.toContain("water the plants");
    expect(sent).not.toContain("You:");
    expect(sent).toContain('"code":"invalid_request"');
    expect(sent.split("\n")).toHaveLength(2);
  });

  it("takes out addresses, keys, tokens, private addresses and the home folder, and keeps what says what went wrong", () => {
    const log = [
      "2026-12-03T10:00:00Z surehand_email_failed: sam@example.com refused the app password",
      "2026-12-03T10:00:01Z surehand_model_failed: a call with sk-proj-abcdefghij1234567890 failed: 429",
      "2026-12-03T10:00:02Z surehand_telegram_stopped: 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0 polling stopped",
      "2026-12-03T10:00:03Z surehand_calendar_failed: https://calendar.google.com/calendar/ical/sam%40gmail.com/private-3f2a9c1d/basic.ics?key=abc answered 404",
      "2026-12-03T10:00:04Z surehand_auth: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "2026-12-03T10:00:05Z surehand_settings_unreadable: couldn't read /Users/sam/Library/Application Support/hubnx Agent/settings.json",
      "2026-12-03T10:00:06Z surehand_secret: 8f14e45fceea167a5a36dedd4bea2543aa1b2c3d left alone? no",
      `2026-12-12T10:00:07Z surehand_discord_stopped: ${fakeDiscordToken()} connection closed`,
    ].join("\n");
    const sent = redactLog(log, "/Users/sam");
    for (const secret of ["sam@example.com", "sk-proj-abcdefghij", "AAHdqTcvCH1vGWJ", "private-3f2a9c1d", "key=abc", "eyJhbGci", "/Users/sam", "8f14e45fceea", "GabcDE", "MTIzNDU2Nzg5"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("surehand_email_failed: <email> refused the app password");
    expect(sent).toContain("failed: 429");
    expect(sent).toContain("~/Library/Application Support/hubnx Agent/settings.json");
    expect(sent).toContain("https://calendar.google.com/calendar/ical/");
  });
});

// Step 8's fresh review, privacy findings 2–5 and the filter: each a way something personal got through.
describe("step 8's review: the redaction", () => {
  const home = "/Users/sam";
  const line = (detail: string) => `2026-12-03T10:00:00Z surehand_turn_failed: ${detail}`;

  it("privacy 2: redacts first and cuts last, so a long line never leaves half a quote, an address or a key", () => {
    const long = line(`${"x".repeat(380)} "Remind me to text my sister Anna about her biopsy result" samantha.smith@example.com 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0`);
    const sent = redactLog(long, home);
    for (const secret of ["Remind me", "biopsy", "samantha", "AAHdqTcv"]) expect(sent).not.toContain(secret);
    expect(sent.length).toBeLessThanOrEqual(400);
  });

  it("privacy 3: pairs quotes in order, escapes and all, and takes single-quoted names too", () => {
    const json = line(`400 {"code": "invalid_request", "message": "Remind me to water the plants every hour"}`);
    expect(redactLog(json, home)).not.toContain("water the plants");
    expect(redactLog(json, home)).toContain('"invalid_request"');
    expect(redactLog(line(`"said \\"water the plants\\" twice"`), home)).not.toContain("plants");
    expect(redactLog(line(`ENOENT: no such file, open '~/hubnx Agent/Divorce papers Sam Smith.pdf'`), home)).not.toContain("Divorce");
  });

  it("privacy 4: an address written %40 inside a calendar's address goes too", () => {
    const sent = redactLog(line("https://calendar.google.com/calendar/ical/sam%40gmail.com/private-3f2a9c1d/basic.ics answered 404"), home);
    expect(sent).not.toContain("sam");
    expect(sent).not.toContain("gmail.com/private");
  });

  it("privacy 5: any home folder in any spelling: Windows' slashes and case, a file URL, %20, the short form", () => {
    for (const path of ["C:\\Users\\Sam Smith\\Documents\\x.txt", "c:/users/sam smith/Documents/x.txt", "file:///C:/Users/Sam%20Smith/Documents/x.txt", "C:\\Users\\SAMANT~1\\AppData\\Local\\Temp\\x", "/USERS/sam/notes.txt", "/home/samantha/notes.txt"]) {
      const sent = redactLog(line(`couldn't open ${path}`), "C:\\Users\\Sam Smith");
      expect(sent, path).not.toMatch(/sam|smith/i);
    }
    // hubnx Agent's own folders stay readable: where its settings are is how a problem is found.
    expect(redactLog(line("couldn't read C:\\Users\\Sam Smith\\AppData\\Roaming\\hubnx Agent\\settings.json"), "C:\\Users\\Sam Smith")).toContain("~\\AppData\\Roaming\\hubnx Agent\\settings.json");
    expect(redactLog(line("couldn't read ~/hubnx Agent/tax return 2026.pdf"), home)).not.toContain("tax return");
  });

  it("keeps only hubnx Agent's own events: another program's `info:` line stays out, `surehand_x key=value` comes in", () => {
    const sent = redactLog(["2026-12-03T10:00:00Z info: user said hello", "2026-12-03T10:00:01Z surehand_update_restart version=0.2.0"].join("\n"), home);
    expect(sent).toBe("2026-12-03T10:00:01Z surehand_update_restart version=0.2.0");
  });
});

// Hermes #157615 (opened 2026-11-18): their redaction let a label-prefixed field dump through mid-line, a secret
// written as `field password: TYPE = "value"`. The same shapes against ours.
describe("Hermes #157615: label-prefixed secrets mid-line", () => {
  const line = (detail: string) => `2026-12-03T10:00:00Z surehand_tool_failed: ${detail}`;
  const cases = [
    ['config dump: field password: str = "hunter2" (from the settings model)', "hunter2"],
    ["request had api_key=sk-abc123 and failed with 401", "sk-abc123"],
    ['body {"user": "x", "token": "tok_9f8e7d", "ok": false}', "tok_9f8e7d"],
    ["header Authorization: Bearer abc.def.ghi rejected", "abc.def.ghi"],
    ["header Authorization: Basic dXNlcjpwYXNz rejected", "dXNlcjpwYXNz"],
    ["sessionToken=Zx81 accessToken: 'q1w2e3' client_secret = s3cr3t", "Zx81"],
  ] as const;
  for (const [detail, secret] of cases) {
    it(`takes out ${secret}`, () => {
      expect(redactLog(line(detail), "/Users/sam")).not.toContain(secret);
    });
  }
  it("keeps words that only look like labels: a token limit, max_tokens, a tokenizer", () => {
    const sent = redactLog(line("token limit reached at max_tokens: 4000 by the tokenizer"), "/Users/sam");
    expect(sent).toContain("token limit reached at max_tokens: 4000 by the tokenizer");
  });
});
