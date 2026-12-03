// `weather`: a town's weather today or tomorrow (docs/decisions/v1-step2.md › 2c), the town found in the list hubnx Agent
// ships (places.ts) and its forecast from MET Norway (weather.ts). It only looks, so it never asks and isn't on a
// receipt. Registered in running/start.ts when the app gives its version (MET's terms accepted 2026-11-20; the
// support address its User-Agent names exists).
import type { SafeTool } from "../agent/guard.ts";
import { findPlace } from "../places/places.ts";
import { metCredit, type metWeather } from "../places/weather.ts";

export function weatherTool(weather: ReturnType<typeof metWeather>): SafeTool {
  return {
    spec: {
      name: "weather",
      description: 'The weather for a town today or tomorrow, from MET Norway. Give the town\'s name, with its country or region after a comma where several share it ("Portland, Oregon"). Temperatures come in °C: give them in °F to people who use those.',
      inputSchema: { type: "object", properties: { place: { type: "string" }, day: { type: "string", enum: ["today", "tomorrow"] } }, required: ["place"] },
    },
    safety: {
      effect: "reads",
      onlyLooks: () => true,
      describe: (input) => ({ summary: `Look up the weather in ${placeOf(input) || "a town"}`, undoable: true }),
    },
    // Under every answer that used MET's data, whatever the model wrote (CC BY 4.0; agent/credits.ts).
    credit: metCredit,
    async run(input, signal) {
      const asked = placeOf(input);
      const place = findPlace(asked);
      if (!place) return { output: `No town called "${asked}" is in hubnx Agent's list of towns of 15,000 people or more: ask the person for the nearest bigger town.`, outcome: "failed" };
      const day = (input as { day?: unknown } | null)?.day === "tomorrow" ? "tomorrow" : "today";
      try {
        return { output: await weather.day(place, day, signal), outcome: "succeeded" };
      } catch (error) {
        return { output: error instanceof Error ? error.message : "The weather service didn't answer.", outcome: "failed" };
      }
    },
  };
}

function placeOf(input: unknown): string {
  const place = (input as { place?: unknown } | null)?.place;
  return typeof place === "string" ? place.trim().slice(0, 120) : "";
}
