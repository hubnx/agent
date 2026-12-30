import { describe, expect, it } from "vitest";
import { scheduleNotice } from "./notice-text.ts";

describe("a schedule's notice", () => {
  it("has the schedule's name above and its words below, said once where they're the same", () => {
    expect(scheduleNotice({ schedule: "Pills", text: "Take the white one" })).toEqual({ title: "Pills", body: "Take the white one" });
    expect(scheduleNotice({ schedule: "Call the bank", text: "call the bank" })).toEqual({ title: "Call the bank", body: "" });
    expect(scheduleNotice({ schedule: "Pills", text: "Pills didn't work: the AI was busy." })).toEqual({ title: "Pills", body: "Pills didn't work: the AI was busy." });
  });

  it("leaves out the name a brief or a find begins with, and Markdown's marks", () => {
    expect(scheduleNotice({ schedule: "Morning brief", text: "Morning brief:\n## Today\n\n- **9:00** Dentist\n- Rain, see [the forecast](https://yr.example/porto)\n1. `npm` news" })).toEqual({
      title: "Morning brief",
      body: "Today\n- 9:00 Dentist\n- Rain, see the forecast\n1. npm news",
    });
    expect(scheduleNotice({ schedule: "Shop", text: "Shop: 2 new items: A lamp https://shop.example/a_b_c" }).body).toBe("2 new items: A lamp https://shop.example/a_b_c");
    const own = "12. March: rename __init__\n- 5 °C\n> 100 bpm";
    expect(scheduleNotice({ schedule: "Lab", text: own }).body).toBe(own);
  });

  it("leaves out control characters and marks that turn the writing round, never an emoji's own", () => {
    expect(scheduleNotice({ schedule: "Shop\u0000", text: "A\u0007 lamp\u202E 5 €\u2069\r\nA\tchair 👩‍🌾" })).toEqual({ title: "Shop", body: "A lamp 5 €\nA chair 👩‍🌾" });
  });

  it("is short, cut between whole characters, and quick on a long text", () => {
    const long = scheduleNotice({ schedule: "n".repeat(200), text: "😀".repeat(5_000) });
    expect(Array.from(long.title)).toHaveLength(80);
    expect(Array.from(long.body)).toHaveLength(200);
    expect(long.body.endsWith("😀…")).toBe(true);
    const start = process.cpuUsage().user;
    for (const text of ["[".repeat(200_000), `${"[a](".repeat(50_000)}`, " ".repeat(200_000), "\n ".repeat(100_000), "\u0000".repeat(200_000)]) scheduleNotice({ schedule: "x", text });
    expect((process.cpuUsage().user - start) / 1_000).toBeLessThan(1_000);
  });
});
