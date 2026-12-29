import { seekHistory } from "./history-window.ts";
import { requestContext, swapTasks } from "./htmx.ts";

// Only presentation state, in this tab. The server still supplies every card,
// including the bodies of disclosures that the reader left open.
type Position = {
  anchor?: { id: string; top: number; process: boolean };
  open: string[];
};
const positions = new Map<string, Position>();
const restoring = new WeakSet<Element>();

function capture(view: HTMLElement, following: boolean): Position {
  const open = Array.from(
    view.querySelectorAll("details[open][id]"),
    (item) => item.id,
  ).slice(-100);
  if (!following) {
    const top = view.getBoundingClientRect().top;
    // A turn can start mid-process on one page but include its boundary
    // on another. Only message IDs survive that regrouping.
    for (const item of view.querySelectorAll(
      '[id^="entry-"]:not([id^="entry-partial-"])',
    )) {
      const box = item.getBoundingClientRect();
      if (box.height && box.bottom > top)
        return {
          anchor: {
            id: item.id,
            top: box.top - top,
            // A combined assistant card can become separate process and
            // answer halves. Prefer the process if that was being inspected.
            process:
              !!item.closest(".process-details") ||
              !!item.querySelector("details[open]"),
          },
          open,
        };
    }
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
  const entry = anchor?.id.replace(/-process$/, "");
  const locate = () => {
    if (!anchor || !entry) return null;
    const process = find(`${entry}-process`);
    return anchor.process ? (process ?? find(entry)) : (find(entry) ?? process);
  };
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
  view.scrollTop +=
    item.getBoundingClientRect().top -
    view.getBoundingClientRect().top -
    anchor.top;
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
