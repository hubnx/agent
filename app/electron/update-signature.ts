// Every update file signed with hubnx Agent's own key, checked before it installs (step 6's review, P3). Windows'
// installer and the AppImage are unsigned by any authority (Artifact Signing isn't set up yet), and
// electron-updater checks them only against the sha512 in the same feed, so anyone able to write a release could have
// shipped code to every copy, a security fix's mark making it install at night unattended. An ed25519 signature per
// file, from the release key, kept on the release Mac and never in git or GitHub (CONTRIBUTING.md › Traps),
// closes that: the public key ships in the app's resources, and a file whose signature doesn't verify never
// installs. The Mac's Squirrel already checks the Developer ID, so a Mac copy needs none. A check build is signed
// with a key of its own, made for the run. Free: Node's own crypto.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";

/** A new key pair, as PEM text: the private one for the release step, the public one for the app. */
export function makeUpdateKeys(): { readonly privateKey: string; readonly publicKey: string } {
  const pair = generateKeyPairSync("ed25519");
  return { privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString() };
}

export function publicKeyOf(privateKey: string): string {
  return createPublicKey(createPrivateKey(privateKey)).export({ type: "spki", format: "pem" }).toString();
}

/**
 * What's signed: the file's name and version with its bytes' digest. A signature of the bytes alone let a genuine older
 * installer be republished as a newer version, and accepted (step 8's review, release M5).
 */
export type SignedFile = { readonly fileName: string; readonly version: string };
const signedMessage = (bytes: Buffer, given: SignedFile) => Buffer.concat([Buffer.from(`surehand-update\n${given.fileName}\n${given.version}\n`), createHash("sha512").update(bytes).digest()]);

/** Signs `file` as this version, writing `<file>.sig` beside it (base64). */
export async function signUpdateFile(file: string, privateKey: string, version: string): Promise<void> {
  await writeFile(`${file}.sig`, `${sign(null, signedMessage(await readFile(file), { fileName: path.basename(file), version }), createPrivateKey(privateKey)).toString("base64")}\n`);
}

/** Whether `signature` (base64) is the key's signature of `file` as the named file and version. */
export async function verifyUpdateFile(file: string, signature: string, publicKey: string | KeyObject, given: SignedFile): Promise<boolean> {
  try {
    return verify(null, signedMessage(await readFile(file), given), typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey, Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

/**
 * Where a file's signature is published, from the copy's own feed record (app-update.yml): beside the file on a
 * generic feed (a check's server), or the release's asset on GitHub (tagged v<version> by the release step).
 */
export function signatureAddress(feedRecord: string, version: string, fileName: string): string | null {
  const value = (key: string) => new RegExp(`^${key}:\\s*['"]?([^'"\\n]+?)['"]?\\s*$`, "m").exec(feedRecord)?.[1];
  const provider = value("provider");
  if (provider === "generic") {
    const base = value("url");
    return base ? new URL(`${encodeURIComponent(fileName)}.sig`, base.endsWith("/") ? base : `${base}/`).toString() : null;
  }
  if (provider === "github") {
    const owner = value("owner");
    const repo = value("repo");
    return owner && repo ? `https://github.com/${owner}/${repo}/releases/download/v${version}/${encodeURIComponent(fileName)}.sig` : null;
  }
  return null;
}

/**
 * Whether a downloaded update file is signed with this copy's key: its signature fetched from where the feed record
 * says, then checked against the file's bytes. Anything missing (the key, the record, the signature) is a no: an
 * unsigned file never installs.
 */
export async function downloadSignedRight(given: {
  readonly file: string;
  readonly fileName: string;
  readonly version: string;
  readonly publicKey: string | null;
  readonly feedRecord: string | null;
  /** The text at an address, or null when it can't be had. */
  readonly fetchText: (address: string) => Promise<string | null>;
}): Promise<boolean> {
  const address = given.feedRecord ? signatureAddress(given.feedRecord, given.version, given.fileName) : null;
  if (!given.publicKey || !address) return false;
  const signature = await given.fetchText(address);
  return signature !== null && verifyUpdateFile(given.file, signature, given.publicKey, { fileName: given.fileName, version: given.version });
}
