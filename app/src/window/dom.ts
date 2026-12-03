/**
 * Builds elements in code. Text goes in as text, never parsed as HTML, so nothing a reply or a page says can inject
 * anything into the window. Copied from Songbrew's src/dom.ts.
 */
type Child = Node | string | null | false | undefined;
type Properties<Tag extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[Tag], "className" | "attributes" | "dataset">> & {
  className?: string;
  dataset?: Record<string, string>;
  attributes?: Record<string, string>;
};

export function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, properties: Properties<Tag> = {}, ...children: Child[]): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  const { dataset, attributes, ...rest } = properties;
  Object.assign(made, rest);
  for (const [key, value] of Object.entries(dataset ?? {})) made.dataset[key] = value;
  for (const [key, value] of Object.entries(attributes ?? {})) made.setAttribute(key, value);
  for (const child of children) if (child) made.append(child);
  return made;
}

export function button(label: string, onClick: () => void, className = ""): HTMLButtonElement {
  return element("button", { type: "button", className, textContent: label, onclick: onClick });
}

export function required<Found extends Element>(selector: string, root: ParentNode = document): Found {
  const found = root.querySelector<Found>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

/** A stable key on a control, so a sheet drawn again can give the keyboard's place back. */
export function withFocus<Element extends HTMLElement>(made: Element, key: string): Element {
  made.dataset["focus"] = key;
  return made;
}
