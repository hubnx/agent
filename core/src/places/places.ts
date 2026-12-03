// Finding a town from the person's words, on this computer (docs/decisions/v1-step2.md › 2c): GeoNames' towns of
// 15,000 people or more, shipped with hubnx Agent (cities-data.ts), so no geocoding service learns where anyone lives
// (Nominatim's terms rule an app's lookups out). "Porto", "Porto, Portugal", "Portland, Oregon", "Zurich" for Zürich.
import { countries, towns } from "./cities-data.ts";

export type Place = {
  readonly name: string;
  /** ISO 3166 code, "PT". */
  readonly country: string;
  readonly countryName: string;
  /** The region's name ("Oregon"), or empty where GeoNames gives none. */
  readonly region: string;
  /** To 4 decimals, as MET Norway asks. */
  readonly latitude: number;
  readonly longitude: number;
  readonly timeZone: string;
};

type Town = Place & { readonly words: readonly string[]; readonly otherWords: readonly string[]; readonly regionWords: string };

/** Lowercase, accents and punctuation taken off: "Zürich" and "zurich" are the same town. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();

let read: { readonly towns: readonly Town[]; readonly countryNames: ReadonlyMap<string, string> } | null = null;

/** Read once, when first asked: 34,000 lines, biggest town first. */
function list() {
  if (read) return read;
  const countryNames = new Map(countries.split("\n").map((line) => line.split("\t") as [string, string]));
  const parsed = towns.split("\n").map((line): Town => {
    const [name = "", ascii = "", country = "", region = "", latitude = "0", longitude = "0", , timeZone = "UTC", others = "", regionCode = ""] = line.split("\t");
    const countryName = countryNames.get(country) ?? country;
    // Its other names ("New York", "Lisboa") and its region's code ("OR", "DC"): what people call them (step 2's review,
    // agent finding 7).
    const otherWords = others.split("|").filter((other) => other !== "").map(plain);
    return { name, country, countryName, region, latitude: Number(latitude), longitude: Number(longitude), timeZone, words: [...new Set([plain(name), plain(ascii)])], otherWords, regionWords: plain(`${region} ${regionCode} ${country} ${countryName}`) };
  });
  read = { towns: parsed, countryNames };
  return read;
}

/** The biggest town by that name, narrowed by any country or region given after a comma; null when none matches. */
export function findPlace(asked: string): Place | null {
  const [town = "", ...narrowing] = asked.split(",");
  const wanted = plain(town);
  if (wanted === "") return null;
  const within = narrowing.map(plain).filter((part) => part !== "");
  const narrowed = (each: Town) => within.every((part) => ` ${each.regionWords} `.includes(` ${part} `));
  // A town's own name before another's other name: Bordeaux is also called "Porto", but "Porto" is Porto.
  const found = list().towns.find((each) => each.words.includes(wanted) && narrowed(each)) ?? list().towns.find((each) => each.otherWords.includes(wanted) && narrowed(each));
  if (!found) return null;
  const { words: _words, otherWords: _otherWords, regionWords: _regionWords, ...place } = found;
  return place;
}
