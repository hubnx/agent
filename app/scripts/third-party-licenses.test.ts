// The open-source licenses hubnx Agent ships (third-party-licenses.ts): the repo's copy is the one a build makes, so
// it can't drift from the lockfile; OpenClaw's notice first; every shipped package with a full license text.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { licenseDecisions, permissive, shippedPackages, thirdPartyLicenses } from "./third-party-licenses.ts";

const repo = path.resolve(import.meta.dirname, "..", "..");

describe("the open-source licenses", () => {
  it("the repo's THIRD_PARTY_LICENSES.txt is what a build makes now: remake it after any dependency changes", () => {
    expect(readFileSync(path.join(repo, "THIRD_PARTY_LICENSES.txt"), "utf8")).toBe(thirdPartyLicenses(repo));
  }, 60_000);

  it("names OpenClaw's MIT notice first, Electron's license and Chromium's notices, and every shipped package with its text", () => {
    const text = thirdPartyLicenses(repo);
    expect(text.indexOf("OpenClaw")).toBeLessThan(text.indexOf("Electron "));
    expect(text).toContain("LICENSES.chromium.html");
    // The QR library the window bundles is shipped too (it was a development dependency, and missed).
    const names = shippedPackages(repo).map((each) => each.name);
    expect(names).toContain("uqr");
    expect(names).not.toContain("vite");
    expect(text).not.toMatch(/carries no license file; its package\.json names the license as/);
  }, 60_000);

  it("ships only permissive code, or code a written decision names: GPL, AGPL, LGPL, MPL or no license stops the build (decided 2026-11-19)", () => {
    for (const license of ["MIT", "ISC", "BSD-3-Clause", "Apache-2.0", "(BSD-3-Clause OR GPL-2.0)", "(MIT OR EUPL-1.1+)"]) expect(permissive(license), license).toBe(true);
    for (const license of ["GPL-3.0", "AGPL-3.0-only", "LGPL-2.1", "MPL-2.0", "", "UNLICENSED"]) expect(permissive(license), license).toBe(false);
    const refused = shippedPackages(repo).filter((each) => !permissive(each.license) && !licenseDecisions[each.name]);
    expect(refused.map((each) => `${each.name} ${each.license}`)).toEqual([]);
  }, 60_000);
});
