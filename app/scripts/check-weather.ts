/**
 * The weather in the window (docs/decisions/v1-step2.md › 2c) on the unpackaged app and the scripted model (port 1234),
 * against a stand-in for MET Norway's forecasts on this computer (never MET): asked in the window, answered with no card
 * and MET's credit under it, added by code since the scripted model leaves it out; MET asked once, with only the User-Agent its terms ask for (the app, its version, the contact)
 * and the town to 4 decimals, nothing of the person. Pictures and the result in surehand/local/weather-check/
 * (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-weather.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { appVersion } from "./start.ts";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "weather-check");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
let failed = false;
const check = (passed: boolean, what: string) => {
  const line = `${passed ? "PASS" : "FAIL"}: ${what}`;
  console.log(line);
  lines.push(line);
  if (!passed) failed = true;
};

const asked: { readonly url: string; readonly headers: Record<string, string | string[] | undefined> }[] = [];
// Two days of hourly forecasts around now, as MET's compact forecast gives them.
const met = createServer((request, response) => {
  asked.push({ url: request.url ?? "", headers: request.headers });
  const hours = Array.from({ length: 48 }, (_, index) => ({ time: new Date(Date.now() + (index - 12) * 3_600_000).toISOString(), data: { instant: { details: { air_temperature: 11 + (index % 6), wind_speed: 4 } }, next_1_hours: { summary: { symbol_code: index % 2 ? "cloudy" : "partlycloudy_day" }, details: { precipitation_amount: 0.1 } } } }));
  response.writeHead(200, { "content-type": "application/json", expires: new Date(Date.now() + 1_800_000).toUTCString() });
  response.end(JSON.stringify({ properties: { timeseries: hours } }));
});
await new Promise<void>((resolve) => met.listen(0, "127.0.0.1", resolve));
const forecastAddress = `http://127.0.0.1:${(met.address() as AddressInfo).port}/forecast`;
const model = await standInModel();
try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_MET_FOR_THIS_RUN: forecastAddress });
  try {
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    await box.fill("What's the weather in Porto today?");
    await box.press("Enter");
    const reply = page.locator(".message.surehand").filter({ hasText: "Data from MET Norway (CC BY 4.0)" });
    await reply.waitFor({ timeout: 30_000 });
    const said = await reply.innerText();
    check(/^Porto, Portugal, today: \d+ to \d+°C; /.test(said.trim()), `the window answers with the town's day in plain words: "${said.trim().split("\n")[0]}"`);
    check(said.trim().endsWith("\nData from MET Norway (CC BY 4.0)") && said.split("Data from MET Norway").length === 2, "MET's credit under the answer, once, added by code where the model left it out, as its license asks");
    check((await page.locator(".card").count()) === 0, "it only looks: no card");
    await page.screenshot({ path: path.join(out, "answer.png") });
  } finally {
    await close();
  }
  const first = asked[0];
  check(asked.length === 1, `MET's stand-in was asked once (${asked.length}), never MET itself`);
  check(first?.headers["user-agent"] === `hubnx Agent/${appVersion} (+https://github.com/hubnx/agent; agent@hubnx.com)`, `with the User-Agent MET's terms ask for, the app's version and the contact: "${String(first?.headers["user-agent"])}"`);
  check(first?.url === "/forecast?lat=41.1485&lon=-8.6110", `the town to 4 decimals: ${first?.url}`);
  const sent = Object.keys(first?.headers ?? {}).sort();
  // Node's fetch sends "accept-language: *", never the computer's language.
  const language = first?.headers["accept-language"];
  check(!sent.some((name) => ["cookie", "authorization", "referer", "from"].includes(name)) && (language === undefined || language === "*"), `nothing of the person: only ${sent.join(", ")}, the language "${String(language)}"`);
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  lines.push(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.log(lines.at(-1));
} finally {
  model.close();
  met.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
