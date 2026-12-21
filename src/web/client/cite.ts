import { replaceRange, textarea } from "./editor.ts";
import { setUpRegion } from "./lifecycle.ts";

const TAP_SLOP = 10;
const HANDLE_CLEARANCE = 48;
const ANSWER = ".assistant-blocks > [data-cite-answer]";
const CONTROL =
  ".markdown-code-header, .artifact-status, button:not(.markdown-file-ref), input, select, textarea, summary, [hidden]";

function element(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

/** Validate selected content, not the containers a browser uses as endpoints. */
function answerRange(range: Range, log: HTMLElement): Range | null {
  const root = element(range.commonAncestorContainer);
  if (!root) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let reply: Element | null = null;
  let content: Range | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const text = node.textContent ?? "";
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : text.length;
    if (!text.slice(start, end).trim()) continue;
    const parent = node.parentElement;
    const owner = parent?.closest(ANSWER)?.closest(".assistant-message");
    if (!owner || !log.contains(owner) || (reply && owner !== reply))
      return null;
    reply = owner;
    // These controls are also unselectable in CSS, so native Selection text
    // retains rendered line breaks without including incidental UI labels.
    if (parent?.closest(CONTROL)) continue;
    if (!content) {
      content = document.createRange();
      content.setStart(node, start);
    }
    content.setEnd(node, end);
  }
  return content;
}

function editorFor(log: HTMLElement) {
  const main = log.closest("main");
  const area = textarea();
  const composer = area?.closest<HTMLElement>("#composer");
  const session = composer?.dataset["sessionId"];
  if (
    !area ||
    area.readOnly ||
    area.matches(":disabled") ||
    area.closest("[hidden], [inert]") ||
    !composer ||
    !session ||
    !log.isConnected ||
    !main?.contains(composer) ||
    main.dataset["sessionId"] !== session
  )
    return null;
  return { area, composer, session };
}

function positionCite(
  button: HTMLButtonElement,
  range: Range,
  log: HTMLElement,
  touch: boolean,
): void {
  const bounds = log.getBoundingClientRect();
  const view = window.visualViewport;
  const left = Math.max(bounds.left, view?.offsetLeft ?? 0);
  const top = Math.max(bounds.top, view?.offsetTop ?? 0);
  const right = Math.min(
    bounds.right,
    view ? view.offsetLeft + view.width : innerWidth,
  );
  const bottom = Math.min(
    bounds.bottom,
    view ? view.offsetTop + view.height : innerHeight,
  );
  const visible = Array.from(range.getClientRects()).filter(
    (rect) =>
      rect.bottom > top &&
      rect.top < bottom &&
      rect.right > left &&
      rect.left < right,
  );
  const first = visible[0];
  const last = visible.at(-1);
  if (!first || !last) {
    button.hidden = true;
    return;
  }
  button.classList.toggle("is-touch", touch);
  button.hidden = false;
  const width = button.offsetWidth;
  const height = button.offsetHeight;
  if (right - left < width || bottom - top < height) {
    button.hidden = true;
    return;
  }
  const insetX = Math.min(8, (right - left - width) / 2);
  const insetY = Math.min(8, (bottom - top - height) / 2);
  if (touch) {
    // Leave the native selection handles and Copy menu alone. Jump to latest
    // occupies the other side of the log, just above the composer.
    const below = bottom - last.bottom;
    const above = first.top - top;
    const useTop = below < height + HANDLE_CLEARANCE && above > below;
    button.style.left = `${String(left + insetX)}px`;
    button.style.top = `${String(useTop ? top + insetY : bottom - height - insetY)}px`;
  } else {
    const x = Math.min(last.right - width, right - width - insetX);
    const below = last.bottom + 6;
    const above = Math.min(last.top, bottom) - height - 6;
    button.style.left = `${String(Math.max(left + insetX, x))}px`;
    button.style.top = `${String(below + height <= bottom ? below : Math.max(top, above))}px`;
  }
}

function appendQuote(area: HTMLTextAreaElement, selected: string): void {
  const separator =
    area.value === "" || area.value.endsWith("\n\n")
      ? ""
      : area.value.endsWith("\n")
        ? "\n"
        : "\n\n";
  const quote = selected
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const text = `${separator}Regarding\n${quote}\n\n`;
  replaceRange(area, area.value.length, area.value.length, text, text.length);
}

export function setUpCite(): void {
  setUpRegion("#log", (log, signal) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "transcript-cite";
    const mark = document.createElement("span");
    mark.textContent = "“";
    mark.setAttribute("aria-hidden", "true");
    button.append(mark, " Cite");
    button.title = "Append selection to your draft";
    button.hidden = true;
    document.body.append(button);

    const coarse = matchMedia("(pointer: coarse)");
    let touchSelection = false;
    let tap: PointerEvent | null = null;
    let interruptedTap = false;
    let pending: {
      range: Range;
      text: string;
      source: string;
      composer: HTMLElement;
      area: HTMLTextAreaElement;
      session: string;
    } | null = null;

    const clear = () => {
      tap = null;
      pending = null;
      button.hidden = true;
    };
    const valid = () => {
      if (!pending) return false;
      const editor = editorFor(log);
      return (
        editor?.area === pending.area &&
        editor.composer === pending.composer &&
        editor.session === pending.session &&
        answerRange(pending.range, log) &&
        pending.range.toString() === pending.source
      );
    };
    const position = (range: Range) => {
      positionCite(button, range, log, touchSelection || coarse.matches);
    };
    const refresh = () => {
      if (!pending) return;
      if (valid()) position(pending.range);
      else clear();
    };
    const sameSelection = (selection: Selection) => {
      if (!pending || selection.rangeCount !== 1) return false;
      const range = answerRange(selection.getRangeAt(0), log);
      return (
        range &&
        range.startContainer === pending.range.startContainer &&
        range.startOffset === pending.range.startOffset &&
        range.endContainer === pending.range.endContainer &&
        range.endOffset === pending.range.endOffset &&
        selection.toString().trim() === pending.text
      );
    };
    document.addEventListener(
      "selectionchange",
      () => {
        const selection = getSelection();
        // A touch can collapse the native selection without ever focusing Cite.
        if (!selection || selection.isCollapsed) {
          if (!tap && document.activeElement !== button) clear();
          return;
        }
        if (tap && sameSelection(selection)) return;
        clear();
        const editor = editorFor(log);
        if (selection.rangeCount !== 1 || !editor) return;
        const range = answerRange(selection.getRangeAt(0), log);
        const text = selection.toString().trim();
        if (!text || !range) return;
        pending = {
          range,
          text,
          source: range.toString(),
          ...editor,
        };
        position(range);
      },
      { signal },
    );
    const append = () => {
      const selection = getSelection();
      if (
        button.hidden ||
        !pending ||
        !valid() ||
        (selection && !selection.isCollapsed && !sameSelection(selection))
      ) {
        clear();
        return;
      }
      const { area, text } = pending;
      clear();
      selection?.removeAllRanges();
      appendQuote(area, text);
    };
    document.addEventListener(
      "pointerdown",
      (event) => {
        interruptedTap = false;
        if (tap) clear();
        if (event.target instanceof Node && !button.contains(event.target)) {
          // A finger down in the log can start a scroll or handle adjustment.
          // Let selectionchange report a dismissal instead of guessing here.
          touchSelection =
            event.pointerType === "touch" && log.contains(event.target);
          if (!touchSelection) clear();
        }
      },
      { capture: true, signal },
    );
    button.addEventListener(
      "pointerdown",
      (event) => {
        if (button.hidden || !pending) return;
        event.preventDefault();
        if (event.pointerType === "touch") {
          if (event.isPrimary) tap = event;
          else clear();
        } else button.focus({ preventScroll: true });
      },
      { signal },
    );
    // Touch implicitly captures the pointer. Reject a drag even if it comes
    // back to the button, and commit on release, not a later synthetic click.
    const track = (event: PointerEvent) => {
      if (
        !tap ||
        tap.pointerId !== event.pointerId ||
        event.pointerType !== "touch"
      )
        return;
      if (
        Math.hypot(event.clientX - tap.clientX, event.clientY - tap.clientY) >
        TAP_SLOP
      ) {
        clear();
      } else if (event.type === "pointerup") {
        const rect = button.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          clear();
        else append();
      }
    };
    button.addEventListener("pointermove", track, { signal });
    button.addEventListener("pointerup", track, { signal });
    const cancelTap = () => {
      if (tap) clear();
    };
    button.addEventListener("pointercancel", cancelTap, { signal });
    button.addEventListener("lostpointercapture", cancelTap, { signal });
    button.addEventListener("contextmenu", cancelTap, { signal });
    addEventListener("blur", cancelTap, { signal });
    // Do not let a compatibility click land on what the hidden button revealed.
    button.addEventListener(
      "touchend",
      (event) => {
        if (event.cancelable) event.preventDefault();
      },
      { passive: false, signal },
    );
    button.addEventListener(
      "click",
      (event) => {
        if (!tap && !interruptedTap && event.pointerType !== "touch") append();
      },
      { signal },
    );
    document.addEventListener(
      "keydown",
      (event) => {
        interruptedTap = false;
        if (!pending) return;
        if (event.key === "Escape") {
          clear();
          event.preventDefault();
        } else if (
          event.key === "Tab" &&
          !event.shiftKey &&
          document.activeElement !== button &&
          !button.hidden
        ) {
          event.preventDefault();
          button.focus({ preventScroll: true });
        }
      },
      { signal },
    );
    button.addEventListener(
      "blur",
      () => {
        if (!tap) clear();
      },
      { signal },
    );
    const reposition = (event: Event) => {
      if (
        event.target instanceof Node &&
        !log.contains(event.target) &&
        !event.target.contains(log)
      )
        return;
      if (tap) {
        // Tail-follow and reader scrolls look alike. Cancel the gesture (including
        // its compatibility click), but keep an unchanged selection for retry.
        const selection = event.target === log ? getSelection() : null;
        if (!selection || selection.isCollapsed || !sameSelection(selection)) {
          clear();
          return;
        }
        tap = null;
        interruptedTap = true;
      }
      refresh();
    };
    document.addEventListener("scroll", reposition, {
      capture: true,
      passive: true,
      signal,
    });
    addEventListener("resize", reposition, { signal });
    window.visualViewport?.addEventListener("resize", reposition, { signal });
    window.visualViewport?.addEventListener("scroll", reposition, { signal });
    const resize = new ResizeObserver(refresh);
    resize.observe(log);
    document.addEventListener("htmx:after:settle", refresh, { signal });
    const observer = new MutationObserver(refresh);
    observer.observe(log, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    signal.addEventListener(
      "abort",
      () => {
        resize.disconnect();
        observer.disconnect();
        clear();
        button.remove();
      },
      { once: true },
    );
  });
}
