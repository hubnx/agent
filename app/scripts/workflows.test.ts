// GitHub's runners cost nothing only in a public repository, and only its standard machines: every workflow started by
// hand runs only there (a private copy's run is skipped), and no job names a larger runner, which is billed even there.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const folder = path.join(import.meta.dirname, "..", "..", ".github", "workflows");
const workflows = readdirSync(folder)
  .filter((name) => name.endsWith(".yml"))
  .map((name) => ({ name, text: readFileSync(path.join(folder, name), "utf8") }));

/** GitHub's standard hosted runners (docs: "GitHub-hosted runners" › standard runners); any other label is a larger one. */
const standardRunners = new Set([
  "ubuntu-latest", "ubuntu-24.04", "ubuntu-22.04", "ubuntu-24.04-arm", "ubuntu-22.04-arm",
  "windows-latest", "windows-2025", "windows-2022", "windows-11-arm",
  "macos-latest", "macos-15", "macos-14", "macos-13",
]);

/** Each job's text, from its name under `jobs:` to the next job's. */
function jobs(text: string): { id: string; text: string }[] {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  return body.split(/^(?=  [a-z0-9-]+:\n)/m).map((job) => ({ id: job.slice(2, job.indexOf(":")), text: job }));
}

describe("the workflows", () => {
  it("are found", () => expect(workflows.length).toBeGreaterThan(5));

  it("started by hand run only in a public repository", () => {
    const unguarded = workflows
      .filter((workflow) => /^ {2}workflow_dispatch:/m.test(workflow.text))
      .flatMap((workflow) => jobs(workflow.text).map((job) => ({ ...job, workflow: workflow.name })))
      .filter((job) => !/^ {4}if: github\.event\.repository\.visibility == 'public'$/m.test(job.text))
      .map((job) => `${job.workflow} › ${job.id}`);
    expect(unguarded).toEqual([]);
  });

  it("name only GitHub's standard runners", () => {
    const labels = workflows.flatMap((workflow) =>
      [...workflow.text.matchAll(/^\s+runs-on: (.+)$/gm)].map((match) => ({ workflow: workflow.name, label: match[1]!.trim() })),
    );
    expect(labels.length).toBeGreaterThan(5);
    expect(labels.filter(({ label }) => !standardRunners.has(label))).toEqual([]);
  });
});
