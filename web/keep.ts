// The side panel is drawn anew whenever data comes in. This keeps that from getting in the way of
// whoever is using it: open sections, typed text, the focus and the scroll position stay.

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const isField = (e: unknown): e is Field => e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement;

/** Whether an element takes keyboard input */
export const isTyping = (e: Element | null) => isField(e) || (e instanceof HTMLElement && e.isContentEditable);

/** Tells an element apart from the others in the panel, also after it was drawn anew */
const signature = (e: Element) => [e.tagName, e.id, e.getAttribute("name"), e.className, JSON.stringify((e as HTMLElement).dataset ?? {})].join("|");

/** Remember what the user has opened, typed and focused; the returned function puts it back */
export function keepState(root: HTMLElement): () => void {
  const open = new Map([...root.querySelectorAll<HTMLDetailsElement>("details[data-key]")].map((d) => [d.dataset.key!, d.open]));
  const forms = [...root.querySelectorAll<HTMLFormElement>("form[id]")].map((f) => ({
    id: f.id,
    hidden: f.hidden,
    values: [...f.elements].filter(isField).map((e) => [e.name, e.value] as const),
  }));
  const active = document.activeElement;
  const focus = active && active !== root && root.contains(active) ? signature(active) : undefined;
  const nth = focus ? [...root.querySelectorAll(active!.tagName)].filter((e) => signature(e) === focus).indexOf(active!) : 0;
  const top = root.scrollTop;
  return () => {
    for (const d of root.querySelectorAll<HTMLDetailsElement>("details[data-key]")) d.open = open.get(d.dataset.key!) ?? d.open;
    for (const f of forms) {
      const now = root.querySelector<HTMLFormElement>(`form[id="${f.id}"]`);
      if (!now) continue;
      now.hidden = f.hidden;
      for (const [name, value] of f.values) {
        const field = now.elements.namedItem(name);
        if (isField(field)) field.value = value;
      }
    }
    if (focus) ([...root.querySelectorAll<HTMLElement>("*")].filter((e) => signature(e) === focus)[nth])?.focus({ preventScroll: true });
    root.scrollTop = top;
  };
}

/**
 * Holds back redrawing while somebody types into the panel or presses a button in it: a new element
 * under the finger would swallow the click, and a new select would close. `redraw` runs afterwards.
 */
export function holdRedraw(root: HTMLElement, redraw: () => void) {
  let pressed = false;
  let due = false;
  const later = () => setTimeout(() => due && !busy() && ((due = false), redraw()), 60);
  const busy = () => pressed || (root.contains(document.activeElement) && isTyping(document.activeElement));
  root.addEventListener("pointerdown", () => (pressed = true));
  for (const type of ["pointerup", "pointercancel"] as const)
    addEventListener(type, () => {
      pressed = false;
      later();
    });
  root.addEventListener("focusout", later);
  return {
    /** true: not now, it is drawn later */
    hold: () => (due = busy()),
  };
}
