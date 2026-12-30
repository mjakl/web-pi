import { seekHistory } from "./history-window.ts";
import { requestContext, swapTasks } from "./htmx.ts";

// Only presentation state, in this tab. The server still supplies every card,
// including the bodies of disclosures that the reader left open.
type Position = {
  anchor?: { id: string; top: number; entry: string };
  open: string[];
};
const stableEntries =
  '[id^="entry-"]:not([id^="entry-partial-"]), [data-fragment-of]:not([data-fragment-of^="entry-partial-"])';
const positions = new Map<string, Position>();
const restoring = new WeakSet<Element>();

// A closed disclosure can still give its children nonzero layout boxes.
// Joining activity across pages then hides the continuation entirely.
function entryBox(entry: Element) {
  if (entry.closest("details:not([open])")) return undefined;
  const box = entry.getBoundingClientRect();
  return box.height > 0 ? box : undefined;
}

export function readingAnchor(view: HTMLElement, fallback?: "previous") {
  const top = view.getBoundingClientRect().top;
  const bottom = top + view.clientHeight;
  let previous: Element | undefined;
  for (const entry of view.querySelectorAll(stableEntries)) {
    const box = entryBox(entry);
    if (!box) continue;
    if (box.top >= bottom) break;
    if (box.bottom > top) return { entry, top: box.top - top };
    previous = entry;
  }
  // A streaming partial may fill the viewport without a stable ID yet.
  if (fallback === "previous" && previous)
    return { entry: previous, top: previous.getBoundingClientRect().top - top };
  return undefined;
}

export function restoreReadingAnchor(
  view: HTMLElement,
  entry: Element | null,
  top: number,
): boolean {
  if (!entry || !view.contains(entry)) return false;
  const box = entryBox(entry);
  if (!box) return false;
  view.scrollTop += box.top - view.getBoundingClientRect().top - top;
  return true;
}

function capture(view: HTMLElement, following: boolean): Position {
  const open = Array.from(
    view.querySelectorAll("details[open][id]"),
    (item) => item.id,
  ).slice(-100);
  const reading = following ? undefined : readingAnchor(view);
  if (reading) {
    const { entry, top } = reading;
    return {
      anchor: {
        id: entry.id,
        top,
        entry: entry.getAttribute("data-fragment-of") ?? entry.id,
      },
      open,
    };
  }
  return { open };
}

async function restore(
  view: HTMLElement,
  position: Position,
  signal: AbortSignal,
  sync: () => void,
) {
  const { anchor, open } = position;
  const find = (id: string) => {
    const item = document.getElementById(id);
    return item && view.contains(item) ? item : null;
  };
  const entry = anchor?.entry;
  const locate = () => anchor && (find(anchor.id) ?? find(anchor.entry));
  if (entry && !locate()) {
    try {
      await seekHistory(view, entry.slice("entry-".length), signal);
    } catch {
      // A rewind or branch switch can retire an old reading position.
      return;
    }
  }
  if (signal.aborted || !view.isConnected) return;
  for (const id of open) {
    const details = find(id);
    if (details instanceof HTMLDetailsElement) details.open = true;
  }
  if (!anchor) return;
  const item = locate();
  if (!item) return;
  // The new page may have a different process disclosure around this card.
  item.closest("details.process-details")?.setAttribute("open", "");
  restoreReadingAnchor(view, item, anchor.top);
  sync();
}

export function rememberReadingPosition(
  view: HTMLElement,
  signal: AbortSignal,
  following: () => boolean,
  sync: () => void,
): void {
  const session = view.closest<HTMLElement>("main")?.dataset["sessionId"];
  if (!session) return;
  // Capture the entry key now: by the time Back starts its request the
  // address and history state already point to the destination.
  const key = `${session}:${window.navigation?.currentEntry?.key ?? ""}`;
  const position = positions.get(key);
  if (restoring.has(view) && position) {
    const cancel = new AbortController();
    const lifetime = AbortSignal.any([signal, cancel.signal]);
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      document.addEventListener(
        name,
        () => {
          cancel.abort();
        },
        { signal: lifetime, passive: true, capture: true },
      );
    }
    void restore(view, position, lifetime, sync).finally(() => {
      cancel.abort();
    });
  }
  document.addEventListener(
    "htmx:before:swap",
    (event) => {
      const ctx = requestContext(event);
      if (
        event.defaultPrevented ||
        !view.isConnected ||
        ctx?.target?.id !== "session-region"
      )
        return;
      positions.delete(key);
      positions.set(key, capture(view, following()));
      if (positions.size > 40)
        positions.delete(positions.keys().next().value ?? "");
      if (ctx.request.headers["HX-History-Restore-Request"] !== "true") return;
      for (const task of swapTasks(event) as { fragment: DocumentFragment }[]) {
        const log = task.fragment.querySelector("#log");
        if (log) restoring.add(log);
      }
    },
    { signal },
  );
}
