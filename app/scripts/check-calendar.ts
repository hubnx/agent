/**
 * Step 5c's proof (docs/decisions/v1-step5.md › 6), against a calendar file served on this computer, never a real
 * calendar, and the scripted model (port 1234): Settings › Calendar connects an address (Outlook's warning shown on the
 * way), saying where read events go; "what's on my calendar today?" reads it: a daily repeat with today's instance
 * moved, an Outlook-zoned call, in the person's zone and clock. Hidden, never taking the screen (app-run.ts). Result in
 * surehand/local/calendar-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-calendar.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "calendar-check");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
let failed = false;
const note = (line: string) => {
  console.log(line);
  lines.push(line);
};
const check = (passed: boolean, what: string) => {
  note(`${passed ? "PASS" : "FAIL"}: ${what}`);
  if (!passed) failed = true;
};

// Today and a week ago in the person's zone (app-run.ts sets Los Angeles), written as a calendar does.
const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000)).replaceAll("-", "");
const today = day(0);
const calendar = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//hubnx Agent//Check//EN",
  "BEGIN:VEVENT", "UID:standup@example.com", "DTSTAMP:20261101T000000Z", `DTSTART;TZID=America/Los_Angeles:${day(-7)}T090000`, `DTEND;TZID=America/Los_Angeles:${day(-7)}T093000`, "RRULE:FREQ=DAILY", "SUMMARY:Standup", "LOCATION:Room 4", "END:VEVENT",
  "BEGIN:VEVENT", "UID:standup@example.com", "DTSTAMP:20261101T000000Z", `RECURRENCE-ID;TZID=America/Los_Angeles:${today}T090000`, `DTSTART;TZID=America/Los_Angeles:${today}T110000`, `DTEND;TZID=America/Los_Angeles:${today}T113000`, "SUMMARY:Standup (moved)", "LOCATION:Room 4", "END:VEVENT",
  "BEGIN:VEVENT", "UID:call@example.com", "DTSTAMP:20261101T000000Z", `DTSTART;TZID=Eastern Standard Time:${today}T150000`, `DTEND;TZID=Eastern Standard Time:${today}T160000`, "SUMMARY:Call with Jo", "END:VEVENT",
  "END:VCALENDAR", "",
].join("\r\n");
let fetched = 0;
const server = createServer((request, response) => {
  if (request.url !== "/private-abc/basic.ics") return void response.writeHead(404).end();
  fetched++;
  response.writeHead(200, { "content-type": "text/calendar" }).end(calendar);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/private-abc/basic.ics`;
const model = await standInModel();

try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" });
  try {
    await page.locator("#open-settings").click();
    const settings = page.locator("dialog#settings");
    await settings.getByRole("button", { name: "Connect your calendar" }).click();
    await settings.getByText("Secret address in iCal format").waitFor({ timeout: 10_000 });
    check((await settings.locator(".email-goes-to").innerText()).startsWith("Events hubnx Agent reads stay on this computer"), "the screen says where read events go");
    await settings.getByRole("radio", { name: "Outlook" }).click();
    check((await settings.getByText("Anyone with this link can read your calendar, and Outlook publishes only 3 months back and ahead.").count()) === 1, "Outlook's screen warns that anyone with the link can read it");
    await settings.getByRole("radio", { name: "iCloud" }).click();
    check((await settings.locator("#calendar-password").count()) === 1 && (await settings.locator("#calendar-address").count()) === 0, "iCloud asks for an app-specific password, never a public link");
    await page.screenshot({ path: path.join(out, "connect.png") });
    await settings.getByRole("radio", { name: "Another calendar" }).click();
    await settings.locator("#calendar-address").fill("http://127.0.0.1:1/nothing.ics");
    await settings.getByRole("button", { name: "Connect", exact: true }).click();
    await settings.getByRole("alert").waitFor({ timeout: 20_000 });
    check((await settings.getByRole("alert").innerText()).startsWith("hubnx Agent couldn't reach the calendar"), "an address that can't be read is refused in words, and nothing kept");
    await settings.locator("#calendar-address").fill(address);
    await settings.getByRole("button", { name: "Connect", exact: true }).click();
    await settings.getByText("Connected: Your calendar").waitFor({ timeout: 30_000 });
    check(fetched >= 1, "the calendar connects once it's been read");
    check(/^(\d+ events?|No events) in the next week/.test(await settings.locator(".calendar-found").innerText()), "Settings says what the first read found, so the person knows it's the right calendar");
    await settings.getByRole("button", { name: "Done", exact: true }).click();

    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    await box.fill("What's on my calendar today?");
    await box.press("Enter");
    const reply = page.locator(".message").filter({ hasText: "Here's your day:" });
    await reply.waitFor({ timeout: 60_000 });
    const words = await reply.innerText();
    check(words.includes("11:00 AM–11:30 AM Standup (moved) · Room 4") && !words.includes("9:00 AM–9:30 AM Standup"), "today's instance of a daily repeat shows moved, and not at its usual time");
    check(words.includes("12:00 PM–1:00 PM Call with Jo"), "an Outlook-zoned call (Eastern) shows in the person's zone");
    check(words.includes("Free after 1:00 PM."), "and when the person is free after");
    await page.screenshot({ path: path.join(out, "day.png") });
  } catch (error) {
    await page.screenshot({ path: path.join(out, "failed.png") }).catch(() => undefined);
    throw error;
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  model.close();
  server.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
