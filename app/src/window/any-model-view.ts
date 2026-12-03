// OpenRouter's "Any model" (docs/decisions/v1-step2.md › 2d): a search over its catalog, read only when the person asks
// for it, so nothing reaches OpenRouter until they do. Used by the key screen and Settings alike.
import type { SurehandBridge, TierOffer } from "../shared/protocol.ts";
import { tierLine, words } from "../shared/words.ts";
import { element } from "./dom.ts";

/** At most this many matches are listed: the catalog has hundreds. */
const shown = 50;

/** A search box and the matches under it; `onPick` gets the model chosen. Starts loading the catalog when made. */
export function anyModelPicker(surehand: SurehandBridge, id: string, onPick: (model: string) => void): HTMLElement {
  const search = element("input", { type: "search", id, placeholder: words.firstRun.anyModelSearch, autocomplete: "off", spellcheck: false, className: "any-model-search" });
  const matches = element("select", { size: 6, className: "any-model-list", attributes: { "aria-label": words.firstRun.anyModelMatches } });
  const status = element("p", { className: "choose-help", attributes: { role: "status" }, textContent: words.firstRun.anyModelLoading });
  let catalog: readonly TierOffer[] = [];
  const fill = () => {
    const wanted = search.value.trim().toLowerCase();
    const found = catalog.filter((each) => wanted === "" || each.name.toLowerCase().includes(wanted) || each.model.toLowerCase().includes(wanted));
    matches.replaceChildren(...found.slice(0, shown).map((each) => element("option", { value: each.model, textContent: tierLine(each) })));
    status.textContent = found.length === 0 ? words.firstRun.anyModelNone : found.length > shown ? words.firstRun.anyModelMore(found.length, shown) : "";
  };
  search.addEventListener("input", fill);
  matches.addEventListener("change", () => onPick(matches.value));
  void surehand.request({ method: "openrouter_models" }).then(
    (read) => {
      catalog = read;
      fill();
    },
    (error: unknown) => (status.textContent = error instanceof Error ? error.message : String(error)),
  );
  return element("div", { className: "any-model" }, search, matches, status);
}
