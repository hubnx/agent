// A town's weather from MET Norway's forecast (docs/decisions/v1-step2.md › 2c), free for any use with credit, under
// its terms (v1-step2.md › 2c's research): a User-Agent naming the app, its version and a
// contact, never the person; coordinates to 4 decimals; each forecast kept until its `Expires` and asked again only
// with `If-Modified-Since`; credited "Data from MET Norway". MET logs each request's address and place in Oslo, which
// the privacy page says (v1-app.md › step 8). On since 2026-11-20, once a person at HubNX had accepted MET's terms; the
// contact the User-Agent names takes mail before any release reaches a person (docs/decisions/v1-step2.md › 2c).
import type { Place } from "./places.ts";

const metForecasts = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
export const metCredit = "Data from MET Norway (CC BY 4.0)";

/** What MET's terms ask every request to carry: the app, its version and a contact, never the person. */
export function metUserAgent(version: string): string {
  return `hubnx Agent/${version} (+https://github.com/hubnx/agent; agent@hubnx.com)`;
}

type Series = readonly {
  readonly time: string;
  readonly data: {
    readonly instant?: { readonly details?: { readonly air_temperature?: number; readonly wind_speed?: number } };
    readonly next_1_hours?: { readonly summary?: { readonly symbol_code?: string }; readonly details?: { readonly precipitation_amount?: number } };
    readonly next_6_hours?: { readonly summary?: { readonly symbol_code?: string }; readonly details?: { readonly precipitation_amount?: number } };
  };
}[];

type Kept = { readonly series: Series; readonly expires: number; readonly lastModified: string | null };

export type WeatherOptions = {
  /** "hubnx Agent/0.1.0 (+https://github.com/hubnx/agent; agent@hubnx.com)": the app, never the person. */
  readonly userAgent: string;
  /** A check's stand-in for MET's forecasts (the app's checks, unpackaged only), so no check ever reaches MET. */
  readonly forecastAddress?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
};

/** One forecast per place, kept for as long as MET says it holds; a fresh object per running hubnx Agent. */
export function metWeather(options: WeatherOptions) {
  const send = options.fetch ?? fetch;
  const forecasts = options.forecastAddress ?? metForecasts;
  const now = options.now ?? (() => new Date());
  const kept = new Map<string, Kept>();

  async function seriesFor(place: Place, signal?: AbortSignal): Promise<Series> {
    const latitude = place.latitude.toFixed(4);
    const longitude = place.longitude.toFixed(4);
    const key = `${latitude},${longitude}`;
    const before = kept.get(key);
    if (before && now().getTime() < before.expires) return before.series;
    const response = await send(`${forecasts}?lat=${latitude}&lon=${longitude}`, {
      headers: { "user-agent": options.userAgent, ...(before?.lastModified ? { "if-modified-since": before.lastModified } : {}) },
      ...(signal ? { signal } : {}),
    }).catch(() => null);
    if (response?.status === 304 && before) {
      kept.set(key, { ...before, expires: expiryOf(response) });
      return before.series;
    }
    if (!response?.ok) throw new Error(response?.status === 429 ? "The weather service asked hubnx Agent to wait: try again in a few minutes." : "The weather service didn't answer: try again later.");
    const body = (await response.json()) as { properties?: { timeseries?: Series } };
    const series = body.properties?.timeseries ?? [];
    kept.set(key, { series, expires: expiryOf(response), lastModified: response.headers.get("last-modified") });
    return series;
  }

  function expiryOf(response: Response): number {
    const stated = Date.parse(response.headers.get("expires") ?? "");
    // Without a stated expiry, half an hour: MET updates its forecasts about hourly.
    return Number.isFinite(stated) ? stated : now().getTime() + 30 * 60_000;
  }

  return {
    /** The day's weather in plain words, credited: "Porto, Portugal, today: 12 to 18°C; morning partly cloudy, …". */
    async day(place: Place, which: "today" | "tomorrow", signal?: AbortSignal): Promise<string> {
      const series = await seriesFor(place, signal);
      const localDate = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: place.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
      const localHour = (at: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: place.timeZone, hour: "2-digit", hourCycle: "h23" }).format(at));
      // The next calendar day in the town, not 24 hours on: clock changes make some days 23 or 25 hours long.
      const today = localDate(now());
      const [year, month, date] = today.split("-").map(Number) as [number, number, number];
      const target = which === "tomorrow" ? new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10) : today;
      const hours = series.filter((entry) => localDate(new Date(entry.time)) === target);
      const where = `${place.name}, ${place.region && place.region !== place.name ? `${place.region}, ` : ""}${place.countryName}`;
      if (hours.length === 0) return `No forecast for ${where} ${which} yet. ${metCredit}.`;
      const temperatures = hours.flatMap((entry) => (typeof entry.data.instant?.details?.air_temperature === "number" ? [entry.data.instant.details.air_temperature] : []));
      const winds = hours.flatMap((entry) => (typeof entry.data.instant?.details?.wind_speed === "number" ? [entry.data.instant.details.wind_speed] : []));
      // Hourly amounts where MET gives them, else the six-hour ones: never both, so nothing is counted twice.
      const hourly = hours.filter((entry) => entry.data.next_1_hours);
      const rain = hourly.length > 0 ? hourly.reduce((sum, entry) => sum + (entry.data.next_1_hours?.details?.precipitation_amount ?? 0), 0) : hours.filter((entry) => localHour(new Date(entry.time)) % 6 === 0).reduce((sum, entry) => sum + (entry.data.next_6_hours?.details?.precipitation_amount ?? 0), 0);
      const partOfDay = (from: number, until: number) => {
        const entry = hours.find((each) => localHour(new Date(each.time)) >= from && localHour(new Date(each.time)) < until);
        const code = entry?.data.next_1_hours?.summary?.symbol_code ?? entry?.data.next_6_hours?.summary?.symbol_code;
        return code ? skyWords(code) : null;
      };
      const parts = [["morning", partOfDay(6, 12)], ["afternoon", partOfDay(12, 18)], ["evening", partOfDay(18, 24)]].flatMap(([name, words]) => (words ? [`${name} ${words}`] : []));
      const facts = [
        temperatures.length > 0 ? `${Math.round(Math.min(...temperatures))} to ${Math.round(Math.max(...temperatures))}°C` : null,
        parts.length > 0 ? parts.join(", ") : null,
        rain >= 0.5 ? `about ${Math.round(rain)} mm of rain or snow` : "little or no rain",
        winds.length > 0 ? `wind up to ${Math.round(Math.max(...winds))} m/s` : null,
      ].filter((fact): fact is string => fact !== null);
      return `${where}, ${which}: ${facts.join("; ")}. ${metCredit}.`;
    },
  };
}

/** MET's symbol in plain words: "lightrainshowers_day" is "light showers", "heavysnowandthunder" "heavy snow and thunder". */
export function skyWords(code: string): string {
  const sky = code.replace(/_(day|night|polartwilight)$/, "");
  const fixed: Record<string, string> = { clearsky: "clear", fair: "mostly clear", partlycloudy: "partly cloudy", cloudy: "cloudy", fog: "fog" };
  if (fixed[sky]) return fixed[sky]!;
  const match = /^(light|heavy)?(rain|sleet|snow)(showers)?(andthunder)?$/.exec(sky);
  if (!match) return sky;
  const [, strength, kind, showers, thunder] = match;
  const what = showers ? (kind === "rain" ? "showers" : `${kind} showers`) : kind!;
  return `${strength ? `${strength} ` : ""}${what}${thunder ? " and thunder" : ""}`;
}
