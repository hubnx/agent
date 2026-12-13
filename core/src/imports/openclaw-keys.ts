// The keys in an OpenClaw install that hubnx Agent can use (docs/port/imports.md › 7; formats under
// What OpenClaw keeps, and where): API keys for a model route hubnx Agent has, and a Telegram or Discord bot token.
// Never a sign-in (an `oauth` or `token` profile: Anthropic's subscription token is one), never a secret reference
// followed, never `${VAR}` filled in. A key is found by name here and read again only after the person's yes.

import type { ModelRoute } from "../models/index.ts";
import { keyProviders, plausibleDiscordToken, routeOfProvider, type FoundKey, type KeyPlace } from "./keys.ts";
import { at, objectOf, parseJson, plainText, textOf } from "./source-files.ts";

/** Keys written into the settings: a provider's `apiKey`, `env.vars`, the older `env.NAME`, the Telegram and Discord tokens. */
export function keysInConfig(config: Record<string, unknown>, path: string, from: string, store: string): FoundKey[] {
  const found: FoundKey[] = [];
  // A value written in, or a `store` reference into OpenClaw's own secret store (its state database, read like its
  // saved sign-ins); never one that runs a command, reads a file or names an environment variable.
  const placeOf = (keys: readonly string[], plausible: (value: string | null) => boolean = () => true): KeyPlace | null => {
    if (plainText(at(config, keys)) !== null) return plausible(plainText(at(config, keys))) ? { kind: "config", path, keys } : null;
    const name = storeName(at(config, keys));
    return name ? { kind: "secret_store", path: store, name } : null;
  };
  for (const provider of keyProviders) {
    for (const id of provider.ids) {
      const place = placeOf(["models", "providers", id, "apiKey"]);
      if (place) found.push({ key: { kind: "model_key", route: provider.route }, place, from });
    }
    for (const name of provider.env) {
      for (const keys of [["env", "vars", name], ["env", name]]) {
        if (plainText(at(config, keys)) !== null) found.push({ key: { kind: "model_key", route: provider.route }, place: { kind: "config", path, keys }, from });
      }
    }
  }
  const telegram = objectOf(at(config, ["channels", "telegram"]));
  const account = textOf(telegram?.["defaultAccount"]);
  for (const keys of [["channels", "telegram", "botToken"], ...(account ? [["channels", "telegram", "accounts", account, "botToken"]] : []), ["env", "vars", "TELEGRAM_BOT_TOKEN"]]) {
    const place = placeOf(keys);
    if (place) found.push({ key: { kind: "telegram_token" }, place, from });
  }
  const discord = objectOf(at(config, ["channels", "discord"]));
  const discordAccount = textOf(discord?.["defaultAccount"]);
  for (const keys of [["channels", "discord", "token"], ...(discordAccount ? [["channels", "discord", "accounts", discordAccount, "token"]] : []), ["env", "vars", "DISCORD_BOT_TOKEN"]]) {
    const place = placeOf(keys, plausibleDiscordToken);
    if (place) found.push({ key: { kind: "discord_token" }, place, from });
  }
  return found;
}

/** The entry a `store` reference names (`{source: "store", provider, id}`), or null for any other kind of value. */
export function storeName(value: unknown): string | null {
  const reference = objectOf(value);
  if (!reference || reference["source"] !== "store") return null;
  const id = textOf(reference["id"]);
  return id && /^[A-Z][A-Z0-9_]{0,127}$/.test(id) ? id : null;
}

/**
 * A secret store entry's value: the team-wide entry of that name, not deleted. Its columns are checked first: an
 * older OpenClaw's store may not have them all.
 */
export function keyFromSecretStore(database: { prepare(sql: string): { all(...values: unknown[]): unknown[]; get(...values: unknown[]): unknown } }, name: string): string | null {
  const columns = new Set((database.prepare("SELECT name FROM pragma_table_info('secret_store_entries')").all() as { name: string }[]).map((row) => row.name));
  if (!columns.has("name") || !columns.has("value")) return null;
  const conditions = ["name = ?", ...(columns.has("scope_kind") ? ["scope_kind = 'team'"] : []), ...(columns.has("deleted_at_ms") ? ["deleted_at_ms IS NULL"] : [])];
  const row = database.prepare(`SELECT value FROM secret_store_entries WHERE ${conditions.join(" AND ")}`).get(name) as { value: unknown } | undefined;
  return plainText(row?.value);
}

/**
 * API-key profiles in an auth store (`{version, profiles: {"<provider>:<name>": {type, provider, key}}}`, or the older
 * flat `{<provider>: {apiKey}}`): only `api_key` profiles whose key is written, not referenced.
 */
export function apiKeyProfiles(store: unknown): { readonly route: ModelRoute; readonly profile: string; readonly key: string }[] {
  const object = objectOf(store);
  if (!object) return [];
  const profiles = objectOf(object["profiles"]) ?? (object["version"] === undefined ? object : null);
  if (!profiles) return [];
  const found: { route: ModelRoute; profile: string; key: string }[] = [];
  for (const [profile, value] of Object.entries(profiles)) {
    const entry = objectOf(value);
    if (!entry) continue;
    const type = textOf(entry["type"]) ?? textOf(entry["mode"]) ?? (entry["apiKey"] !== undefined || entry["api_key"] !== undefined ? "api_key" : null);
    if (type !== "api_key" && type !== "apiKey") continue;
    const route = routeOfProvider(textOf(entry["provider"]) ?? profile.split(":")[0]!);
    const key = plainText(entry["key"]) ?? plainText(entry["apiKey"]) ?? plainText(entry["api_key"]);
    // Ollama runs on this computer and needs no key; its "keys" are placeholders ("ollama-local").
    if (route && route !== "ollama" && key) found.push({ route, profile, key });
  }
  return found;
}

/** How many sign-ins a store holds that aren't API keys (subscriptions, accounts): never taken, but named. */
export function signInProfiles(store: unknown): number {
  const profiles = objectOf(objectOf(store)?.["profiles"]);
  if (!profiles) return 0;
  return Object.values(profiles).filter((value) => {
    const type = textOf(objectOf(value)?.["type"]) ?? textOf(objectOf(value)?.["mode"]);
    return type === "token" || type === "oauth";
  }).length;
}

/** The profile's key from a store's JSON text, for reading a key again after the yes. */
export function keyFromStoreText(text: string, profile: string): string | null {
  const parsed = parseJson(text);
  if ("failed" in parsed) return null;
  return apiKeyProfiles(parsed.value).find((each) => each.profile === profile)?.key ?? null;
}

/** The value a config key path holds, for reading a key again after the yes. */
export function keyFromConfig(config: Record<string, unknown>, keys: readonly string[]): string | null {
  return plainText(at(config, keys));
}
