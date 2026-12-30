import { activitySummary, type ActivityCounts } from "@core/activity";

// A server-rendered run can straddle independently morphed fragments. Share
// one summary and open state without moving a card (or its pending fetch)
// out of its HTMX owner. Prose and history gaps always break the run.
function* rows(root: Element): Generator<Element> {
  for (const node of root.children) {
    if (
      node.matches(".turn, .turn-finished, #turn-live, [data-history-window]")
    )
      yield* rows(node);
    else yield node;
  }
}

const continuations = new WeakMap<HTMLDetailsElement, HTMLDetailsElement[]>();
function join(group: HTMLDetailsElement[]) {
  const first = group[0];
  if (!first) return;
  const wasJoined =
    continuations.has(first) || first.classList.contains("is-continuation");
  if (group.length === 1 && !wasJoined) return;
  const summary = activitySummary(
    group.map(
      (node) => JSON.parse(node.dataset["activity"] ?? "{}") as ActivityCounts,
    ),
  );
  const update = (selector: string, value: string) => {
    const label = first.querySelector(selector);
    if (label && label.textContent !== value) label.textContent = value;
  };
  update(".process-label", summary.label);
  update(".process-failures", summary.failures);
  update(".process-duration", summary.duration);
  const open = group.some((node) => node.open);
  for (const node of group) {
    node.classList.toggle("is-continuation", node !== first);
    if (node.open !== open) node.open = open;
    continuations.delete(node);
  }
  if (group.length > 1) continuations.set(first, group.slice(1));
}

export function joinActivity(root: Element | null) {
  if (!root) return;
  // An older page ending mid-turn can put the changed-file chips between
  // two activity fragments. Keep them below the continuation instead.
  if (root.id === "messages") {
    for (const section of root.querySelectorAll(".turn[data-continued]")) {
      const previous = section.previousElementSibling;
      const end = previous?.matches("[data-history-window]")
        ? previous.lastElementChild
        : previous;
      const chips = end?.querySelector(":scope > .written-files");
      if (chips) section.append(chips);
    }
  }
  let group: HTMLDetailsElement[] = [];
  for (const row of rows(root)) {
    if (row instanceof HTMLDetailsElement && row.hasAttribute("data-activity"))
      group.push(row);
    else if (group.length) {
      join(group);
      group = [];
    }
  }
  join(group);
}

export function setUpActivity(view: HTMLElement, signal: AbortSignal) {
  joinActivity(view.querySelector("#turn"));
  view.addEventListener(
    "toggle",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLDetailsElement)) return;
      for (const next of continuations.get(target) ?? [])
        if (next.open !== target.open) next.open = target.open;
    },
    { signal, capture: true },
  );
}

/** Pi assigns an entry ID when a partial message finishes. Its thinking
 * blocks keep their order, but neither their IDs nor their parent survive.
 * Match only new cards; never reopen a previous round's reasoning. */
function successor(
  card: Element,
  source: Element,
  fragment: DocumentFragment,
): Element | null | undefined {
  const same = fragment.getElementById(card.id);
  if (same) return same;
  if (card.matches(".process-details")) {
    const child = card.querySelector(
      ".thinking-card, .tool-card, .subagent-card",
    );
    if (child)
      return successor(child, source, fragment)?.closest(".process-details");
  }
  if (card.id.startsWith("tool-partial-")) {
    const call = (id: string) => id.slice(id.indexOf("--") + 2);
    return [...fragment.querySelectorAll('[id^="tool-"]')].find(
      (next) =>
        call(next.id) === call(card.id) && !document.getElementById(next.id),
    );
  }
  if (!card.id.startsWith("thinking-partial-")) return null;
  const index = [
    ...source.querySelectorAll('.thinking-card[id^="thinking-partial-"]'),
  ].indexOf(card);
  return [...fragment.querySelectorAll(".thinking-card")].filter(
    (next) =>
      !document.getElementById(next.id) ||
      next.id.startsWith("thinking-partial-"),
  )[index];
}

// HTMX ignores `open` during morphs. A new parent around a moving card
// can therefore lose it even if it is present in the incoming markup.
// Restore on the actual nodes before HTMX processes deferred body loaders.
type Offset = { element: Element; top: number; left: number };
const reopen = new WeakMap<object, { ids: Set<string>; offsets: Offset[] }>();
export function carryActivity(
  source: Element | null,
  task: { fragment: DocumentFragment; swapSpec?: { style: string } },
) {
  if (!source || !task.fragment) return;
  const ids = new Set<string>();
  const offsets: Offset[] = [];
  for (const card of source.querySelectorAll("details[open][id]")) {
    const next = successor(card, source, task.fragment);
    if (!next) continue;
    // On append, transfer immutable loaded cards themselves. Replacing a
    // long output with a short loader clamps the reader to the tail and
    // loses full-output expansion, nested disclosures and scroll position.
    if (
      task.swapSpec?.style === "beforeend" &&
      card.id === next.id &&
      (card.matches(".thinking-card") ||
        card.querySelector(
          ":scope > .tool-result[hx-morph-skip]:not([hx-get])",
        ))
    ) {
      next.setAttribute("hx-preserve", "");
      // The hidden HTMX transfer container can reset inner scroll offsets.
      for (const element of card.querySelectorAll(
        "pre, .markdown-code-body, .markdown-oversized-body",
      )) {
        if (element.scrollTop || element.scrollLeft)
          offsets.push({
            element,
            top: element.scrollTop,
            left: element.scrollLeft,
          });
      }
    }
    ids.add(next.id);
    const parent = card.closest(".process-details");
    const group = next.closest(".process-details");
    if (group && (!parent || parent.hasAttribute("open"))) ids.add(group.id);
  }
  if (ids.size) reopen.set(task, { ids, offsets });
}

export function restoreActivity(view: HTMLElement, event: Event) {
  const task = (event as CustomEvent<{ task: object }>).detail.task;
  const state = reopen.get(task);
  if (!state) return;
  reopen.delete(task);
  for (const id of state.ids) {
    const card = document.getElementById(id);
    if (card instanceof HTMLDetailsElement && view.contains(card) && !card.open)
      card.open = true;
  }
  for (const { element, top, left } of state.offsets) {
    element.scrollTop = top;
    element.scrollLeft = left;
  }
}
