import {
  carryActivity,
  joinActivity,
  setUpActivity,
  restoreActivity,
} from "./activity.ts";
import { setUpArtifacts } from "./artifacts.ts";
import { requestContext, swapTasks } from "./htmx.ts";
import { setUpImagePreview } from "./images.ts";
import { setUpMarkdownLinks } from "./markdown-links.ts";
import { setUpRegion } from "./lifecycle.ts";
import { rememberReadingPosition, stableEntries } from "./reading-position.ts";
import { setUpRail } from "./rail.ts";
import { setUpSavedSession } from "./saved-session.ts";
import { setUpCite } from "./cite.ts";

// Everything the transcript needs from the browser: staying at the tail while
// a turn streams, keeping the reading position when an older page is
// prepended, and the copy buttons.

/** Within this many pixels of the bottom counts as "at the end". */
const TAIL_TOLERANCE = 8;
const COPIED_MS = 1500;

export function isAtTail(
  top: number,
  clientHeight: number,
  scrollHeight: number,
): boolean {
  return scrollHeight - top - clientHeight <= TAIL_TOLERANCE;
}

/**
 * pi-web's `getLiveFollowAttached` (lib/chat-lazy-load.ts): only a scroll
 * upwards lets go of the tail. Asking "is it at the tail" alone would let go
 * halfway through a jump that chases a still-growing transcript - the file
 * panel narrowing the column, an image loading - and leave the reader a
 * screenful short of the end with the jump button showing.
 */
export function followsTail(
  wasFollowing: boolean,
  previousTop: number,
  top: number,
  clientHeight: number,
  scrollHeight: number,
): boolean {
  if (isAtTail(top, clientHeight, scrollHeight)) return true;
  if (top < previousTop) return false;
  return wasFollowing;
}

/** Each button's pending reset, so a second click restarts it. */
const copiedResets = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * pi-web swaps the label and the icon for 1.5s and turns the button accent.
 * The message button carries both states in the markup, a code-block button
 * only a label; `data-copied` is what the stylesheet keys the colour on.
 */
async function copyText(button: HTMLElement, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return;
  }
  const label = button.querySelector("[data-copy-idle]") === null;
  if (label) button.textContent = "Copied";
  button.dataset["copied"] = "1";
  clearTimeout(copiedResets.get(button));
  copiedResets.set(
    button,
    setTimeout(() => {
      // A fixed label: a second click would read "Copied" back as the idle one.
      if (label) button.textContent = "Copy";
      delete button.dataset["copied"];
    }, COPIED_MS),
  );
}

function setUpCopy(): void {
  document.body.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const message = target.closest<HTMLElement>("[data-copy]");
    if (message) {
      // The extension card copies from inside its disclosure's summary row;
      // copying there must not open the panel underneath.
      if (message.closest("summary")) event.preventDefault();
      const source =
        message.parentElement?.querySelector<HTMLElement>("[data-copy-source]");
      void copyText(message, source?.textContent ?? "");
      return;
    }
    const button = target.closest<HTMLElement>("[data-copy-code]");
    if (!button) return;
    const code = button.closest(".markdown-code-block")?.querySelector("code");
    void copyText(button, code?.textContent ?? "");
  });
}

export function setUpTranscript(): void {
  setUpRail();
  setUpImagePreview();
  setUpCopy();
  setUpCite();
  setUpMarkdownLinks();
  setUpArtifacts();
  // Native cleanup removes triggers, but does not abort ordinary requests.
  // A rewritten transcript must not keep fetching or accept a late old page.
  // Body-targeted history actions belong to navigation: their response restores
  // the composer even when their own SSE update has already removed the button.
  document.addEventListener("htmx:before:cleanup", (event) => {
    const owner = event.target;
    if (
      owner instanceof Element &&
      owner.closest("#log") &&
      owner.getAttribute("hx-target") !== "body"
    )
      owner.dispatchEvent(new Event("htmx:abort"));
  });
  document.addEventListener("htmx:before:response", (event) => {
    const { sourceElement, request, target } = requestContext(event);
    if (
      target !== document.body &&
      sourceElement.closest("#log") &&
      (!sourceElement.isConnected || request.signal.aborted)
    )
      event.preventDefault();
  });
  setUpRegion("#log", mountTranscript);
  setUpSavedSession();
}

/** Settled messages survive status swaps, including pages loaded while busy. */
function syncHistoryActions(
  view: HTMLElement,
  target?: EventTarget | null,
  previousBusy?: boolean,
): boolean {
  const state = document.getElementById("session-state");
  const busy =
    state?.hasAttribute("data-running") === true ||
    state?.hasAttribute("data-bash-running") === true ||
    state?.hasAttribute("data-compacting") === true;
  // The list carries its own fresh busy state, possibly ahead of this tab.
  const list =
    target instanceof Element && target.id === "status"
      ? document.getElementById("branch-list")
      : null;
  const notice = list?.querySelector<HTMLElement>("[role=status]");
  if (list && notice?.hidden === busy) {
    notice.hidden = !busy;
    for (const button of list.querySelectorAll("button"))
      button.disabled = busy;
  }
  // A live delta never inserts settled history controls. Still reconcile on
  // every busy transition, and on pagination or a whole-history replacement.
  if (
    busy === previousBusy &&
    target instanceof Element &&
    (target.id === "turn-live" ||
      target.id === "status" ||
      target.id === "live-recovery")
  )
    return busy;
  for (const button of view.querySelectorAll<HTMLButtonElement>(
    "[data-history-action]",
  )) {
    if (button.disabled !== busy) button.disabled = busy;
    if (button.dataset["historyAction"] === "rewind") {
      if (button.hidden !== busy) button.hidden = busy;
    } else {
      const title = button.dataset[busy ? "busyTitle" : "idleTitle"];
      if (title !== undefined) {
        if (button.title !== title) button.title = title;
        const parent = button.parentElement;
        if (parent && parent.title !== title) parent.title = title;
      }
    }
  }
  return busy;
}

function mountTranscript(view: HTMLElement, signal: AbortSignal): void {
  const jump = document.getElementById("jump-to-latest");
  setUpActivity(view, signal);
  let historyBusy = syncHistoryActions(view);
  let follow = true;
  let previousTop = 0;
  let newMessages = false;
  let announced: boolean | undefined;
  let handoff:
    | {
        ctx: ReturnType<typeof requestContext>;
        anchor?: { id: string; top: number };
      }
    | undefined;
  const sync = () => {
    // The two completion swaps can temporarily clamp the viewport to the tail.
    if (handoff) return;
    const { scrollTop: top, clientHeight, scrollHeight } = view;
    follow = followsTail(follow, previousTop, top, clientHeight, scrollHeight);
    previousTop = top;
    const atTail = isAtTail(top, clientHeight, scrollHeight);
    if (atTail) newMessages = false;
    if (jump) {
      if (jump.hidden !== atTail) jump.hidden = atTail;
      // Scrolling can call sync every frame. Only a change of message state
      // needs to touch the label, title and accessibility tree.
      if (announced === newMessages) return;
      announced = newMessages;
      jump.classList.toggle("has-new-messages", newMessages);
      jump.title = newMessages
        ? "New messages — jump to latest"
        : "Jump to latest";
      jump.setAttribute("aria-label", jump.title);
      const label = jump.querySelector<HTMLElement>("[data-new-messages]");
      if (label) label.hidden = !newMessages;
    }
  };
  view.addEventListener("scroll", sync, { passive: true, signal });
  // Expanding a long log at the tail should not pull its header out from
  // under the reader. Scrolling back to the bottom resumes following.
  view.addEventListener(
    "click",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".process-details summary") &&
        !event.target.closest("details")?.hasAttribute("open")
      )
        follow = false;
    },
    { signal },
  );
  jump?.addEventListener(
    "click",
    () => {
      newMessages = false;
      follow = true;
      view.scrollTo({
        top: view.scrollHeight,
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    },
    { signal },
  );

  // A saved tool result can resize an existing card above the viewport. Keep
  // the first visible entry at the same offset, rather than anchoring the tail.
  const readingAnchor = () => {
    const top = view.getBoundingClientRect().top;
    for (const entry of view.querySelectorAll(stableEntries)) {
      const box = entry.getBoundingClientRect();
      if (box.bottom > top) return { entry, top: box.top };
    }
    return undefined;
  };
  let savedAnchor: ReturnType<typeof readingAnchor>;
  view.addEventListener(
    "web-pi:saved-before",
    () => {
      if (!follow) savedAnchor = readingAnchor();
    },
    { signal },
  );
  view.addEventListener(
    "web-pi:saved-after",
    (event) => {
      if (!follow) {
        if (savedAnchor?.entry.isConnected)
          view.scrollTop +=
            savedAnchor.entry.getBoundingClientRect().top - savedAnchor.top;
        if ((event as CustomEvent<{ content: boolean }>).detail.content)
          newMessages = true;
      } else view.scrollTop = view.scrollHeight;
      savedAnchor = undefined;
      sync();
    },
    { signal },
  );

  // Joining across a prepended page can also change the height *below* the
  // reader (for example file chips). Use distance to bottom only as fallback.
  let anchor: {
    reading: ReturnType<typeof readingAnchor>;
    bottom: number;
  } | null = null;
  document.addEventListener(
    "htmx:before:swap",
    (event) => {
      if (signal.aborted || !view.isConnected) return;
      const tasks = swapTasks(event) as {
        target: Element | string;
        swapSpec?: { style: string };
        fragment: DocumentFragment;
      }[];
      const targetOf = (target: Element | string) =>
        typeof target === "string" ? document.querySelector(target) : target;
      const history = tasks.find(
        (task) =>
          targetOf(task.target) === view.querySelector("#messages") &&
          task.swapSpec?.style === "beforeend",
      );
      const live = tasks.find((task) => {
        const owner = targetOf(task.target);
        return (
          owner &&
          view.contains(owner) &&
          (owner.id === "turn-live" || owner.id === "turn")
        );
      });
      // When one frame settles the old turn and starts the next, match its
      // partial only to history, never to the next turn's first activity.
      if (live && !history) carryActivity(targetOf(live.target), live);
      if (history && live && targetOf(live.target)?.id === "turn") {
        carryActivity(view.querySelector("#turn"), history);
        // Read the current position, even if its scroll event is still queued.
        sync();
        const top = view.getBoundingClientRect().top;
        let entry: Element | undefined;
        if (!follow) {
          for (const item of view.querySelectorAll(stableEntries)) {
            const rect = item.getBoundingClientRect();
            if (rect.height === 0) continue;
            entry = item;
            if (rect.bottom > top) break;
          }
        }
        // A live prose slice keeps the same anchor after grouping. Never
        // open adjacent reasoning just because the reader was reading prose.
        const replacement = entry
          ? history.fragment.getElementById(entry.id)
          : null;
        handoff = {
          ctx: requestContext(event),
          ...(entry
            ? {
                anchor: {
                  id: replacement?.id ?? entry.id,
                  top: entry.getBoundingClientRect().top,
                },
              }
            : {}),
        };
        // Open only the process containing the reader, before it enters layout.
        // Otherwise its hidden entries cannot anchor the replacement viewport.
        replacement
          ?.closest("details.process-details")
          ?.setAttribute("open", "");
      }
      if (
        tasks.some(({ target }) => {
          const element = targetOf(target);
          return (
            element instanceof Element &&
            view.contains(element) &&
            element.classList.contains("load-earlier")
          );
        })
      ) {
        anchor = {
          reading: readingAnchor(),
          bottom: view.scrollHeight - view.scrollTop,
        };
      }
    },
    { signal },
  );
  const finishHandoff = (event: Event) => {
    if (!handoff || handoff.ctx !== requestContext(event)) return;
    const { anchor: reading } = handoff;
    handoff = undefined;
    if (signal.aborted || !view.isConnected) return;
    if (reading) {
      const entry = document.getElementById(reading.id);
      if (entry && view.contains(entry))
        view.scrollTop += entry.getBoundingClientRect().top - reading.top;
    } else if (follow) view.scrollTop = view.scrollHeight;
    // Do not interpret our own correction as an upward reader scroll.
    previousTop = view.scrollTop;
    sync();
  };
  document.addEventListener("htmx:after:swap", finishHandoff, { signal });
  // Also release the guard when HTMX cancels or fails a swap.
  document.addEventListener("htmx:finally:swap", finishHandoff, { signal });
  document.addEventListener(
    "htmx:after:settle",
    (event) => {
      if (signal.aborted || !view.isConnected) return;
      const target = event.target;
      if (target instanceof Element && view.contains(target)) {
        restoreActivity(view, event);
        if (target.closest("#turn")) joinActivity(view.querySelector("#turn"));
        if (
          anchor !== null ||
          target.id === "messages" ||
          target.matches(".turn, [data-history-window], .history-gap")
        )
          joinActivity(view.querySelector("#messages"));
      }
      historyBusy = syncHistoryActions(view, target, historyBusy);
      // Only the log and the running turn move the reader to the tail. A tool
      // card fetching its own body must leave the scroll position alone.
      const appended =
        target instanceof Element &&
        view.contains(target) &&
        ["messages", "turn", "turn-live"].includes(target.id);
      if (anchor !== null) {
        const { reading, bottom } = anchor;
        if (reading?.entry.isConnected)
          view.scrollTop +=
            reading.entry.getBoundingClientRect().top - reading.top;
        else view.scrollTop = Math.max(0, view.scrollHeight - bottom);
        anchor = null;
      } else if (!handoff && follow && appended) {
        view.scrollTop = view.scrollHeight;
      }
      sync();
    },
    { signal },
  );

  view.scrollTop = view.scrollHeight;
  // Images can resize the transcript after this jump. Follow the growth
  // until the reader scrolls away from the tail.
  const content = view.firstElementChild;
  if (content) {
    const resize = new ResizeObserver(() => {
      if (signal.aborted || !view.isConnected || handoff) return;
      if (follow) view.scrollTop = view.scrollHeight;
      else sync();
    });
    resize.observe(content);
    signal.addEventListener(
      "abort",
      () => {
        resize.disconnect();
      },
      { once: true },
    );
  }
  sync();
  rememberReadingPosition(view, signal, () => follow, sync);
}
