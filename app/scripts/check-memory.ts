/**
 * Step 4c's proof (docs/decisions/v1-step4.md › 4c, v1-app.md › Built in order 4): the Memory sheet from its own
 * header button, every line with who wrote it, when and where from; a line edited; a line forgotten and its change
 * undone; the changes listed; the Log opened where a line came from; "Bring in from another assistant" at its foot and
 * no longer in Settings. Memory and its record are seeded in the run's own data folder. Hidden, never taking the screen
 * (app-run.ts). Result in surehand/local/memory-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-memory.ts
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";

const out = path.join(local, "memory-check");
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
const memoryFile = (name: string) => readFile(path.join(dataFolder, "memory", name), "utf8").catch(() => "");

// What hubnx Agent remembers before the run: a line by hubnx Agent in a conversation, one from an OpenClaw import, one
// written by hand (no record), as the record of changes keeps them.
const at = new Date(Date.now() - 60 * 60_000).toISOString();
async function seed(data: string): Promise<void> {
  const memory = path.join(data, "memory");
  await mkdir(memory, { recursive: true });
  await writeFile(path.join(memory, "USER.md"), "- Always call me Sam.\n");
  await writeFile(path.join(memory, "MEMORY.md"), "- Sam rides a blue 2019 Trek.\n- Sam's sister Jo visits on the first weekend of each month.\n");
  const records = [
    { id: "c-seed-1", at, file: "MEMORY.md", before: null, after: "Sam rides a blue 2019 Trek.", by: { kind: "surehand", callId: "call-seed" }, undoes: null },
    { id: "c-seed-2", at, file: "MEMORY.md", before: null, after: "Sam's sister Jo visits on the first weekend of each month.", by: { kind: "import", importId: "20261117-100000-openclaw", source: "OpenClaw", from: "MEMORY.md, line 3" }, undoes: null },
  ];
  await writeFile(path.join(memory, "changes.jsonl"), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  // The same fact said in a conversation, its window copy and a note: where "Delete those too" reaches.
  await mkdir(path.join(data, "sessions"), { recursive: true });
  const said = [
    { type: "user_message", at, content: [{ type: "text", text: "I ride a blue 2019 Trek. Is it dry tomorrow?" }] },
    { type: "assistant_turn", at, text: "I'll remember your blue 2019 Trek. Tomorrow is dry.", toolCalls: [], heldBackCalls: [], replay: null, stopReason: "end", usage: { input: 1, output: 1 }, cost: { usd: 0 } },
  ];
  await writeFile(path.join(data, "sessions", "2026-11-17-app.jsonl"), said.map((record) => `${JSON.stringify(record)}\n`).join(""));
  await mkdir(path.join(data, "app"), { recursive: true });
  await writeFile(path.join(data, "app", "thread.jsonl"), `${JSON.stringify({ kind: "message", id: "m1", at, by: "person", text: "I ride a blue 2019 Trek. Is it dry tomorrow?", via: null })}\n`);
  await mkdir(path.join(memory, "notes"), { recursive: true });
  await writeFile(path.join(memory, "notes", "2026-11-17.md"), "# 2026-11-17\n\n- 09:00 Sam's blue 2019 Trek is due a service.\n- 10:00 Booked the dentist for Thursday.\n");
  // An import that keeps a note to search (decision 6's Kept to search).
  const imported = path.join(data, "imports", "20261117-100000-openclaw");
  await mkdir(path.join(imported, "kept", "notes"), { recursive: true });
  await writeFile(path.join(imported, "kept", "notes", "a.md"), "Jo likes tulips.\n");
  await writeFile(path.join(imported, "plan.json"), JSON.stringify({ version: 1, id: "20261117-100000-openclaw", source: "openclaw", roots: { workspace: "/nowhere" }, madeAt: at, files: [], items: [{ id: "n1", from: "OpenClaw's memory folder", becomes: { kind: "kept_files", label: "1 note from OpenClaw's memory folder", files: [{ path: "kept/notes/a.md", from: "memory/a.md", passages: 1, ledgerKey: "note|1" }] }, starts: "ticked", why: null, ledgerKeys: [] }], leftBehind: [], alreadyImported: 0 }));
  await writeFile(path.join(imported, "applied.json"), JSON.stringify({ at, ticked: ["n1"], memory: [], schedules: [], skills: [], outcomes: [] }));
}

try {
  const { page, close } = await launchApp(null, seed);
  try {
    const sheet = page.locator("dialog#memory");
    await page.locator("#open-memory").click();
    await sheet.locator(".memory-line").first().waitFor({ timeout: 20_000 });
    const text = await sheet.innerText();
    check(text.includes("This is everything hubnx Agent remembers. Forgotten lines are kept for 30 days so you can undo, then removed."), "the Memory sheet opens from its own header button, saying it's everything and that forgotten lines are kept 30 days");
    const order = await page.locator(".top-bar-actions button").evaluateAll((buttons) => buttons.map((each) => each.getAttribute("aria-label")));
    check(order.join(" · ") === "Schedules · Log · Memory · Settings", `the header reads ${order.join(" · ")}`);
    // A memory file's line (Notes' lines are found within their day).
    const lineOf = (words: string) => sheet.locator(".memory-file .memory-line").filter({ hasText: words });
    // Seeded an hour ago: "today", or the date just after midnight.
    check(/hubnx Agent, in a conversation · (today|[A-Z][a-z]+ \d{1,2}|\d{1,2} [A-Z][a-z]+) at \d{1,2}:\d{2}/.test(await lineOf("blue 2019 Trek").innerText()), "a line hubnx Agent wrote says so, and when");
    check((await lineOf("sister Jo").innerText()).includes("From OpenClaw (MEMORY.md, line 3)"), "a line from an import says which, and where it came from");
    check((await lineOf("Always call me Sam.").innerText()).includes("Edited by you, or from before hubnx Agent kept track"), "a line with no record says it was written by hand, or before the record");
    await page.screenshot({ path: path.join(out, "memory.png") });

    // The review's window points: Escape closes the field, not the sheet; the same words saved record nothing.
    await lineOf("sister Jo").getByRole("button", { name: "Edit" }).click();
    await sheet.locator(".memory-edit").press("Escape");
    await page.waitForTimeout(300);
    check((await page.locator("dialog#memory[open]").count()) === 1 && (await sheet.locator(".memory-edit").count()) === 0, "Escape in a line's field closes the field, not the sheet");
    await lineOf("sister Jo").getByRole("button", { name: "Edit" }).click();
    await sheet.getByRole("button", { name: "Save" }).click();
    await page.waitForTimeout(500);
    check((await lineOf("sister Jo").innerText()).includes("From OpenClaw") && (await memoryFile("changes.jsonl")).split("\n").filter(Boolean).length === 2, "saving the same words is no change: the line keeps its story, nothing is recorded");

    // Edited: the person's words, recorded as theirs.
    await lineOf("Always call me Sam.").getByRole("button", { name: "Edit" }).click();
    await sheet.locator(".memory-edit").fill("Always call me Sam, never Samuel.");
    await sheet.getByRole("button", { name: "Save" }).click();
    await lineOf("never Samuel").waitFor({ timeout: 10_000 });
    check((await memoryFile("USER.md")) === "- Always call me Sam, never Samuel.\n" && (await lineOf("never Samuel").innerText()).includes("You ·"), "an edit is saved in USER.md and shown as yours");
    check(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset["focus"] === "edit:USER.md:Always call me Sam, never Samuel."), "after a save, the keyboard is on that line's Edit, not the top of the sheet");

    // Added by the person (v1-step4.md › Decided 4), and refused past the room left, with the count.
    const worth = sheet.locator('.memory-file[data-file="MEMORY.md"]');
    await worth.getByRole("button", { name: "Add a line" }).click();
    await worth.locator(".memory-add input").fill("Sam's bike shop is Cycle Lisbon.");
    await worth.getByRole("button", { name: "Save" }).click();
    await lineOf("Cycle Lisbon").waitFor({ timeout: 10_000 });
    check((await memoryFile("MEMORY.md")).includes("- Sam's bike shop is Cycle Lisbon.") && (await lineOf("Cycle Lisbon").innerText()).includes("You ·"), "Add a line writes the person's line into MEMORY.md, shown as theirs");
    const about = sheet.locator('.memory-file[data-file="USER.md"]');
    await about.getByRole("button", { name: "Add a line" }).click();
    await about.locator(".memory-add input").fill("x".repeat(4_100));
    await about.getByRole("button", { name: "Save" }).click();
    await sheet.locator(".memory-status").getByText(/^About you is full\. This line is [\d,]+ characters too long for the room left: shorten it, or remove a line you don't need\.$/).waitFor({ timeout: 10_000 });
    check(!(await memoryFile("USER.md")).includes("xxxx"), "a line past the room left is refused, with the count shown");
    await about.getByRole("button", { name: "Cancel" }).click();

    // Forgotten, then undone: the step's proof.
    await lineOf("blue 2019 Trek").getByRole("button", { name: "Forget" }).click();
    await sheet.locator(".memory-status").getByText(/^Forgotten\. You can undo this until /).waitFor({ timeout: 10_000 });
    check(!(await memoryFile("MEMORY.md")).includes("Trek") && (await lineOf("blue 2019 Trek").count()) === 0, "Forget takes the line out of MEMORY.md and the sheet, saying until when it can be undone");
    await page.screenshot({ path: path.join(out, "forgotten.png") });
    await sheet.locator(".memory-status").getByRole("button", { name: "Undo" }).click();
    await lineOf("blue 2019 Trek").waitFor({ timeout: 10_000 });
    check((await memoryFile("MEMORY.md")).includes("- Sam rides a blue 2019 Trek."), "Undo puts the forgotten line back in MEMORY.md");
    check((await lineOf("blue 2019 Trek").innerText()).includes("hubnx Agent, in a conversation"), "put back, the line keeps its story: hubnx Agent wrote it");

    await sheet.locator(".memory-changes summary").click();
    const changes = await sheet.locator(".memory-change-list").innerText();
    check(/You forgot “Sam rides a blue 2019 Trek\.”[\s\S]*undone/.test(changes) && changes.includes("You put back “Sam rides a blue 2019 Trek.”") && changes.includes("You changed “Always call me Sam.” to “Always call me Sam, never Samuel.”"), "the changes list the edit, the forget (undone) and the putting back");
    await page.screenshot({ path: path.join(out, "changes.png") });
    const record = await memoryFile("changes.jsonl");
    check(record.split("\n").filter(Boolean).length === 6, "the record holds the two seeded changes and the run's four");

    // Where a line came from: that day's Log.
    await lineOf("blue 2019 Trek").getByRole("button", { name: "Show in the Log" }).click();
    await page.locator("dialog#log[open]").waitFor({ timeout: 10_000 });
    check(true, "Show in the Log opens the Log");
    await page.locator("dialog#log").getByRole("button", { name: "Done" }).click();

    // The import's door: at the Memory sheet's foot, no longer in Settings.
    await page.locator("#open-memory").click();
    await sheet.getByRole("button", { name: "Bring in from another assistant" }).click();
    await page.locator("dialog#imports[open]").waitFor({ timeout: 10_000 });
    check(true, "Bring in from another assistant opens from the Memory sheet's foot");
    await page.locator("dialog#imports").getByRole("button", { name: "Done" }).click();
    await page.locator("#open-settings").click();
    await page.locator("dialog#settings[open]").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    check((await page.locator("dialog#settings").getByRole("button", { name: "Bring in from another assistant" }).count()) === 0, "Settings no longer holds Bring in from another assistant");
    await page.locator("dialog#settings").getByRole("button", { name: "Done", exact: true }).click();

    // Forgotten again, and where else it is (v1-step4.md › Decided 2): shown, ticked, deleted after a warning.
    await page.locator("#open-memory").click();
    await lineOf("blue 2019 Trek").getByRole("button", { name: "Forget" }).click();
    const notice = sheet.locator(".memory-status");
    await notice.getByText(/^Also in /).waitFor({ timeout: 10_000 });
    const also = await notice.locator(".memory-also").innerText();
    check(/Also in a past conversation, a note and hubnx Agent's record of changes\./.test(also), `the notice says where else it is: "${also.replace(/\s+/g, " ").trim()}"`);
    await notice.getByRole("button", { name: "Show" }).click();
    const rows = notice.locator(".memory-copy-list li");
    const shown = await rows.allInnerTexts();
    check(shown.length >= 4 && shown.every((row) => /Trek|entr/.test(row)) && (await notice.locator(".memory-copy-list input:checked").count()) === shown.length, `each copy is listed with where and when, all ticked (${shown.length})`);
    await page.screenshot({ path: path.join(out, "copies.png") });
    // The note is kept: unticked.
    await rows.filter({ hasText: "due a service" }).locator("input").uncheck();
    await notice.getByRole("button", { name: "Delete those too" }).click();
    await notice.getByText(/can't be undone\.$/).waitFor({ timeout: 5_000 });
    check((await notice.innerText()).includes("This can't be undone.") && !(await notice.innerText()).includes("Telegram"), "Delete those too says it can't be undone first (no Telegram line without Telegram)");
    await notice.getByRole("button", { name: "Delete", exact: true }).click();
    await notice.getByText(/^Forgotten in memory/).waitFor({ timeout: 15_000 });
    const after = await notice.innerText();
    check(after.includes("Forgotten in memory, a past conversation and hubnx Agent's record of changes."), `the line after says what was removed and where: "${after.trim()}"`);
    const session = await readFile(path.join(dataFolder, "sessions", "2026-11-17-app.jsonl"), "utf8");
    const thread = await readFile(path.join(dataFolder, "app", "thread.jsonl"), "utf8");
    check(!session.includes("Trek") && session.includes("Is it dry tomorrow?") && !thread.includes("Trek") && !(await memoryFile("changes.jsonl")).includes("Trek"), "the ticked sentences are gone from the conversation, the window's copy and the record; the rest of what was said stays");
    check((await memoryFile("notes/2026-11-17.md")).includes("Trek"), "the unticked note is left as it was");
    await sheet.locator(".memory-changes summary").click();
    check((await sheet.locator(".memory-change-list").innerText()).includes("no longer kept"), "the changes say a line was forgotten, without its words");
    await page.screenshot({ path: path.join(out, "deleted.png") });

    // Notes (decision 6): a day's notes, a line forgotten and put back.
    const day = sheet.locator('.memory-day[data-file="notes/2026-11-17.md"]');
    check(/· 2 notes$/.test((await day.locator("summary").innerText()).trim()), "Notes shows the day, collapsed, with how many notes");
    await day.locator("summary").click();
    await day.locator(".memory-line").filter({ hasText: "dentist" }).getByRole("button", { name: "Forget" }).click();
    await notice.getByText(/^Forgotten\. You can undo this until /).waitFor({ timeout: 10_000 });
    check(!(await memoryFile("notes/2026-11-17.md")).includes("dentist"), "a note line is forgotten like a memory line");
    await notice.getByRole("button", { name: "Undo" }).first().click();
    await notice.getByText(/^Undone/).waitFor({ timeout: 10_000 });
    check((await memoryFile("notes/2026-11-17.md")).includes("- 10:00 Booked the dentist for Thursday."), "and put back by Undo");

    // Kept to search (decision 6): one row per import, removed after saying it can't be undone.
    const kept = sheet.locator('.memory-kept [data-kept="20261117-100000-openclaw"]');
    check((await kept.innerText()).includes("From OpenClaw · 1 note from OpenClaw's memory folder"), "Kept to search shows what an import keeps, one row");
    await kept.getByRole("button", { name: "Remove" }).click();
    check((await kept.innerText()).includes("This can't be undone. The lines it brought into memory stay."), "Remove asks first, saying memory's lines stay");
    await kept.locator(".memory-confirm").getByRole("button", { name: "Remove" }).click();
    await notice.getByText(/^Removed/).waitFor({ timeout: 10_000 });
    check((await sheet.locator(".memory-kept").count()) === 0 && (await readFile(path.join(dataFolder, "imports", "20261117-100000-openclaw", "kept", "notes", "a.md"), "utf8").then(() => false, () => true)), "Remove takes the import's kept notes for good");
    await page.screenshot({ path: path.join(out, "notes-kept.png") });
  } catch (error) {
    await page.screenshot({ path: path.join(out, "failed.png") }).catch(() => undefined);
    note(`The sheet said: ${(await page.locator("dialog#memory").innerText().catch(() => "")).slice(0, 600).replace(/\s+/g, " ")}`);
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
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
