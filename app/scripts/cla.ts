/**
 * The contributor license agreement's checks, run by .github/workflows/cla.yml from this repository's own base branch,
 * never a pull request's code: on a pull request, every commit author must have signed (or be exempt); on a comment
 * that is exactly the sentence, the commenter's signature is recorded in signatures/cla.json on the `cla-signatures`
 * branch, so main takes no bot writes. The rules are the functions below, tested; the rest fetches and writes through
 * `gh`. Built for hubnx Agent's dual license (AGPL-3.0, and a commercial one HubNX may offer), decided 2026-11-19.
 *
 *   node app/scripts/cla.ts check   (env: GH_TOKEN, REPO, PR)
 *   node app/scripts/cla.ts sign    (env: GH_TOKEN, REPO, PR, COMMENT_ID, COMMENTER, COMMENTER_ID, BODY)
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The one sentence that signs, as the bot's comment asks for it. */
export const signingSentence = "I have read the CLA and I agree to it.";
const marker = "<!-- hubnx-agent-cla -->";
export const askComment = `${marker}\nThanks for this! Before it can be merged, please post this comment once: ${signingSentence}\n\nThe CLA: [individual](https://github.com/hubnx/agent/blob/main/docs/cla/individual.md) · signing for a company: [corporate](https://github.com/hubnx/agent/blob/main/docs/cla/corporate.md), emailed to agent@hubnx.com.`;

export type Signature = { readonly login: string; readonly id: number; readonly signedAt: string; readonly comment: string; readonly pullRequest: number };
export type Signatures = { readonly signed: readonly Signature[] };
/**
 * Exempt by an explicit list, never guessed from a name (.github/cla-exempt.json): bots by login, since a login ending in
 * [bot] belongs to a GitHub App, which no person can register; the people a company's Corporate CLA on file covers by
 * account id, as signatures are (a login let go can be taken over), their login kept only for a person reading the list.
 * When a Corporate CLA arrives, each Schedule A login's id is `gh api users/<login> --jq .id`, read that day.
 */
export type Exempt = { readonly bots: readonly string[]; readonly corporate: readonly { readonly login: string; readonly id: number }[] };

/** The exempt list as written, refused loudly when a covered person has no account id (a bare login never counts). */
export function exemptFrom(json: unknown): Exempt {
  const given = json as { bots?: unknown; corporate?: unknown } | null;
  const bots = given?.bots;
  const corporate = given?.corporate;
  const valid = Array.isArray(bots) && bots.every((login) => typeof login === "string") && Array.isArray(corporate) && corporate.every((member) => typeof (member as { login?: unknown })?.login === "string" && Number.isInteger((member as { id?: unknown })?.id));
  if (!valid) throw new Error('CLA_EXEMPT_INVALID: .github/cla-exempt.json needs "bots": [login, …] and "corporate": [{ "login": …, "id": <account id> }, …]');
  return { bots: bots as string[], corporate: corporate as { login: string; id: number }[] };
}
/** A commit's author: a GitHub account (its login and its id, which never changes), or an address no account is linked to. */
export type Author = { readonly login: string | null; readonly id: number | null; readonly email: string };

/** Whether a comment signs: the sentence alone, its spacing at either end aside. */
export function signs(body: string): boolean {
  return body.trim() === signingSentence;
}

/**
 * Who still has to sign, in words a person reads: by login, or by address when the commit isn't linked to an account.
 * A signature counts by account id, as it's kept: a login can be renamed (its owner then signed again in vain, kept
 * once by id but never matched) or taken over by someone else once let go.
 */
export function unsigned(authors: readonly Author[], signatures: Signatures, exempt: Exempt, canWrite: (login: string) => boolean): string[] {
  const signed = new Set(signatures.signed.map((signature) => signature.id));
  const covered = new Set(exempt.corporate.map((member) => member.id));
  const bots = new Set(exempt.bots.map((login) => login.toLowerCase()));
  const missing = new Set<string>();
  for (const author of authors) {
    if (author.login === null) missing.add(`${author.email} (a commit not linked to a GitHub account)`);
    else if (!(author.id !== null && (signed.has(author.id) || covered.has(author.id))) && !bots.has(author.login.toLowerCase()) && !canWrite(author.login)) missing.add(`@${author.login}`);
  }
  return [...missing];
}

/** The signatures with one more, kept once per account however often it signs. */
export function withSignature(signatures: Signatures, signature: Signature): Signatures {
  if (signatures.signed.some((each) => each.id === signature.id)) return signatures;
  return { signed: [...signatures.signed, signature] };
}

function gh(args: readonly string[], input?: string): string {
  return execFileSync("gh", args, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
}

function ghJson<T>(args: readonly string[]): T {
  return JSON.parse(gh(["api", ...args])) as T;
}

const branch = "cla-signatures";
const file = "signatures/cla.json";

function readSignatures(repo: string): { readonly signatures: Signatures; readonly sha: string | null } {
  try {
    const found = ghJson<{ content: string; sha: string }>([`repos/${repo}/contents/${file}?ref=${branch}`]);
    return { signatures: JSON.parse(Buffer.from(found.content, "base64").toString("utf8")) as Signatures, sha: found.sha };
  } catch {
    return { signatures: { signed: [] }, sha: null };
  }
}

function ensureBranch(repo: string): void {
  try {
    ghJson([`repos/${repo}/git/ref/heads/${branch}`]);
  } catch {
    const defaultBranch = ghJson<{ default_branch: string }>([`repos/${repo}`]).default_branch;
    const head = ghJson<{ object: { sha: string } }>([`repos/${repo}/git/ref/heads/${defaultBranch}`]).object.sha;
    gh(["api", "-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${head}`]);
  }
}

function canWriteIn(repo: string): (login: string) => boolean {
  return (login) => {
    try {
      return ["admin", "maintain", "write"].includes(ghJson<{ permission: string }>([`repos/${repo}/collaborators/${login}/permission`]).permission);
    } catch {
      return false;
    }
  };
}

function check(repo: string, pr: number): void {
  const authors = ghJson<{ author: { login: string; id: number } | null; commit: { author: { email: string } } }[]>(["--paginate", `repos/${repo}/pulls/${pr}/commits`]).map((each) => ({ login: each.author?.login ?? null, id: each.author?.id ?? null, email: each.commit.author.email }));
  const exempt = exemptFrom(JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", ".github", "cla-exempt.json"), "utf8")));
  const missing = unsigned(authors, readSignatures(repo).signatures, exempt, canWriteIn(repo));
  const head = ghJson<{ head: { sha: string } }>([`repos/${repo}/pulls/${pr}`]).head.sha;
  gh(["api", "-X", "POST", `repos/${repo}/statuses/${head}`, "-f", "context=CLA", "-f", `state=${missing.length === 0 ? "success" : "pending"}`, "-f", `description=${missing.length === 0 ? "Everyone has signed the CLA" : `Waiting for: ${missing.join(", ")}`.slice(0, 140)}`]);
  if (missing.length === 0) return;
  const comments = ghJson<{ body: string }[]>(["--paginate", `repos/${repo}/issues/${pr}/comments`]);
  if (!comments.some((comment) => comment.body.includes(marker))) gh(["api", "-X", "POST", `repos/${repo}/issues/${pr}/comments`, "-f", `body=${askComment}`]);
}

function sign(repo: string, pr: number, environment: NodeJS.ProcessEnv): void {
  if (!signs(environment["BODY"] ?? "")) return;
  ensureBranch(repo);
  const { signatures, sha } = readSignatures(repo);
  const signature: Signature = { login: environment["COMMENTER"] ?? "", id: Number(environment["COMMENTER_ID"]), signedAt: new Date().toISOString(), comment: `https://github.com/${repo}/pull/${pr}#issuecomment-${environment["COMMENT_ID"]}`, pullRequest: pr };
  const next = withSignature(signatures, signature);
  if (next !== signatures) {
    const content = Buffer.from(`${JSON.stringify(next, null, 2)}\n`).toString("base64");
    gh(["api", "-X", "PUT", `repos/${repo}/contents/${file}`, "-f", `message=CLA signed by @${signature.login}`, "-f", `content=${content}`, "-f", `branch=${branch}`, ...(sha ? ["-f", `sha=${sha}`] : [])]);
  }
  check(repo, pr);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const repo = process.env["REPO"] ?? "";
  const pr = Number(process.env["PR"]);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(pr)) throw new Error("CLA_INPUT: REPO and PR are needed");
  if (process.argv[2] === "check") check(repo, pr);
  else if (process.argv[2] === "sign") sign(repo, pr, process.env);
  else throw new Error(`CLA_COMMAND: "${process.argv[2] ?? ""}" isn't check or sign`);
}
