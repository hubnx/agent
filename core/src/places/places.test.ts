// A town found on this computer, and its weather from MET Norway as its terms ask (docs/decisions/v1-step2.md › 2c):
// an identifying User-Agent, 4 decimals, each forecast kept until it expires and asked again only if changed.
import { describe, expect, it } from "vitest";
import { weatherTool } from "../tools/weather-tool.ts";
import { findPlace } from "./places.ts";
import { metCredit, metUserAgent, metWeather, skyWords } from "./weather.ts";

describe("finding a town", () => {
  it("finds the biggest by its name, any accent, narrowed by country or region", () => {
    expect(findPlace("Porto")).toMatchObject({ name: "Porto", country: "PT", latitude: 41.1485, longitude: -8.611, timeZone: "Europe/Lisbon" });
    expect(findPlace("zurich")).toMatchObject({ name: "Zürich", country: "CH" });
    expect(findPlace("Portland, Maine")).toMatchObject({ region: "Maine" });
    expect(findPlace("Portland, Oregon")).toMatchObject({ region: "Oregon" });
    expect(findPlace("Paris, US")).toMatchObject({ country: "US" });
    expect(findPlace("Paris")).toMatchObject({ country: "FR" });
    // Step 2's review, agent finding 7: what people call them.
    expect(findPlace("New York")).toMatchObject({ country: "US", region: "New York" });
    expect(findPlace("Frankfurt")).toMatchObject({ country: "DE" });
    expect(findPlace("Kiev")).toMatchObject({ country: "UA" });
    expect(findPlace("Lisboa")).toMatchObject({ name: "Lisbon" });
    expect(findPlace("Portland, OR")).toMatchObject({ region: "Oregon" });
    expect(findPlace("Washington, DC")).toMatchObject({ country: "US", region: "District of Columbia" });
    expect(findPlace("Nowhere-on-earth")).toBeNull();
    expect(findPlace("  ")).toBeNull();
  });
});

const porto = findPlace("Porto")!;
const at = (iso: string, temperature: number, symbol: string, rain = 0, wind = 3) => ({ time: iso, data: { instant: { details: { air_temperature: temperature, wind_speed: wind } }, next_1_hours: { summary: { symbol_code: symbol }, details: { precipitation_amount: rain } } } });
const forecast = { properties: { timeseries: [at("2026-11-17T09:00:00Z", 12.4, "partlycloudy_day"), at("2026-11-17T14:00:00Z", 17.6, "lightrain", 1.2, 6), at("2026-11-17T19:00:00Z", 14, "cloudy", 1.5)] } };

describe("the weather from MET Norway", () => {
  it("asks with the app's User-Agent and the town to 4 decimals, and says the day in plain words, credited", async () => {
    const asked: { url: string; userAgent: string | null }[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      asked.push({ url, userAgent: new Headers(init?.headers).get("user-agent") });
      return new Response(JSON.stringify(forecast), { headers: { expires: "Tue, 17 Nov 2026 12:30:00 GMT", "last-modified": "Tue, 17 Nov 2026 11:55:00 GMT" } });
    }) as typeof fetch;
    const weather = metWeather({ userAgent: "hubnx Agent/0.1.0 (+https://github.com/hubnx/agent; agent@hubnx.com)", fetch: fetcher, now: () => new Date("2026-11-17T12:00:00Z") });
    expect(await weather.day(porto, "today")).toBe(`Porto, Portugal, today: 12 to 18°C; morning partly cloudy, afternoon light rain, evening cloudy; about 3 mm of rain or snow; wind up to 6 m/s. ${metCredit}.`);
    expect(asked[0]).toEqual({ url: "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=41.1485&lon=-8.6110", userAgent: "hubnx Agent/0.1.0 (+https://github.com/hubnx/agent; agent@hubnx.com)" });
    // Until it expires, the kept forecast answers: MET isn't asked again.
    await weather.day(porto, "today");
    expect(asked).toHaveLength(1);
  });

  it("asks again after expiry only if it changed, and keeps the forecast it has when it hasn't", async () => {
    let clock = new Date("2026-11-17T12:00:00Z");
    const sent: (string | null)[] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("if-modified-since"));
      return sent.length === 1 ? new Response(JSON.stringify(forecast), { headers: { expires: "Tue, 17 Nov 2026 12:30:00 GMT", "last-modified": "Tue, 17 Nov 2026 11:55:00 GMT" } }) : new Response(null, { status: 304, headers: { expires: "Tue, 17 Nov 2026 13:30:00 GMT" } });
    }) as typeof fetch;
    const weather = metWeather({ userAgent: "hubnx Agent/test", fetch: fetcher, now: () => clock });
    await weather.day(porto, "today");
    clock = new Date("2026-11-17T12:45:00Z");
    expect(await weather.day(porto, "today")).toContain("12 to 18°C");
    expect(sent).toEqual([null, "Tue, 17 Nov 2026 11:55:00 GMT"]);
  });

  it("names the app, its version and the contact MET's terms ask for, never the person; a check's stand-in is asked instead of MET", async () => {
    expect(metUserAgent("0.1.0")).toBe("hubnx Agent/0.1.0 (+https://github.com/hubnx/agent; agent@hubnx.com)");
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(forecast));
    }) as typeof fetch;
    await metWeather({ userAgent: metUserAgent("0.1.0"), forecastAddress: "http://127.0.0.1:9/forecast", fetch: fetcher, now: () => new Date("2026-11-17T12:00:00Z") }).day(porto, "today");
    expect(asked).toEqual(["http://127.0.0.1:9/forecast?lat=41.1485&lon=-8.6110"]);
  });

  it("names MET's symbols plainly", () => {
    expect(["clearsky_night", "lightrainshowers_day", "heavysnowandthunder", "sleetshowers_polartwilight", "fog"].map(skyWords)).toEqual(["clear", "light showers", "heavy snow and thunder", "sleet showers", "fog"]);
  });

  it("as a tool, only looks, and says plainly when the town isn't in the list", async () => {
    const tool = weatherTool(metWeather({ userAgent: "hubnx Agent/test", fetch: (async () => new Response(JSON.stringify(forecast))) as typeof fetch, now: () => new Date("2026-11-17T12:00:00Z") }));
    expect(tool.safety.effect).toBe("reads");
    expect(tool.safety.onlyLooks?.({ place: "Porto" })).toBe(true);
    expect(await tool.run({ place: "Porto" }, new AbortController().signal, { id: "c1" })).toMatchObject({ outcome: "succeeded", output: expect.stringContaining("Porto, Portugal, today") });
    expect(await tool.run({ place: "Nowhere-on-earth" }, new AbortController().signal, { id: "c2" })).toMatchObject({ outcome: "failed", output: expect.stringContaining('No town called "Nowhere-on-earth" is in hubnx Agent\'s list') });
  });
});
