// The models a person's ChatGPT plan allows (docs/decisions/v1-step2.md › 2d), from their account's own catalog, as
// OpenAI's Sign in with ChatGPT docs say: GET /v1/models with the same token the calls use, its `models` array, those
// meant for display (`visibility: "list"`), in the server's order. There's no fixed list: it
// depends on the account.

export type PlanModel = { readonly model: string; readonly name: string };

type WireModel = { slug?: unknown; display_name?: unknown; visibility?: unknown };

/** Null when the catalog can't be read; the plan's own models otherwise, the first its default. */
export async function chatGPTPlanModels(accessToken: string, options: { readonly fetch?: typeof fetch; readonly baseUrl?: string } = {}): Promise<readonly PlanModel[] | null> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`${options.baseUrl ?? "https://api.openai.com/v1"}/models`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: WireModel[] };
    const listed = (body.models ?? []).flatMap((model) => (model.visibility === "list" && typeof model.slug === "string" ? [{ model: model.slug, name: typeof model.display_name === "string" ? model.display_name : model.slug }] : []));
    return listed.length > 0 ? listed : null;
  } catch {
    return null;
  }
}
