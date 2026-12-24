import { linkifyPlainText } from "@core/linkify";

// The notice shelf. Fragments arrive from the session stream (`hx-partial`),
// client-side failures arrive as a `web-pi:toast` HX-Trigger event, and both
// land in the same list: at most five visible, five seconds each, paused
// while the pointer rests on one or the keyboard is inside it. A notice is
// plain text; only the addresses in it become links.

const VISIBLE = 5;
const LIFETIME_MS = 5000;

function shelf(): HTMLElement | null {
  return document.getElementById("toasts");
}

function schedule(toast: HTMLElement): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const held = { pointer: false, focus: false };
  const hold = (by: keyof typeof held, on: boolean): void => {
    held[by] = on;
    clearTimeout(timer);
    if (held.pointer || held.focus) return;
    timer = setTimeout(() => {
      toast.remove();
    }, LIFETIME_MS);
  };
  hold("pointer", false);
  toast.addEventListener("mouseenter", () => {
    hold("pointer", true);
  });
  toast.addEventListener("mouseleave", () => {
    hold("pointer", false);
  });
  toast.addEventListener("focusin", () => {
    hold("focus", true);
  });
  toast.addEventListener("focusout", (event) => {
    // Moving between the text and a link inside it is not leaving.
    hold("focus", toast.contains(event.relatedTarget as Node | null));
  });
  toast.addEventListener("click", (event) => {
    // A link in the notice is followed, not a request to dismiss it.
    if (event.target instanceof Element && event.target.closest("a")) return;
    toast.remove();
  });
}

function trim(list: HTMLElement): void {
  while (list.children.length > VISIBLE) list.firstElementChild?.remove();
}

export function showToast(
  message: string,
  level: "info" | "warning" | "error" = "error",
): void {
  const list = shelf();
  if (!list) return;
  const toast = document.createElement("div");
  toast.className = `notice-shelf-item is-${level}`;
  toast.setAttribute("role", level === "error" ? "alert" : "status");
  const dot = document.createElement("span");
  dot.className = "notice-shelf-dot";
  const text = document.createElement("span");
  text.tabIndex = 0;
  text.className = "notice-shelf-text";
  text.innerHTML = linkifyPlainText(message);
  toast.append(dot, text);
  list.append(toast);
  schedule(toast);
  trim(list);
}

export function setUpToasts(): void {
  // HTMX targets document itself if the control (e.g. Clear stars) was
  // replaced before its error arrived. Capture also covers local body events.
  document.addEventListener(
    "web-pi:toast",
    (event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail !== "object" || detail === null) return;
      const { message, level } = detail as {
        message?: unknown;
        level?: unknown;
      };
      if (typeof message !== "string") return;
      showToast(
        message,
        level === "info" || level === "warning" ? level : "error",
      );
    },
    true,
  );
  // Server-rendered toasts are appended by htmx; give them the same timers.
  document.body.addEventListener("htmx:after:settle", (event) => {
    const list = shelf();
    if (!list || event.target !== list) return;
    for (const child of [...list.children]) {
      const toast = child as HTMLElement;
      if (toast.dataset["timed"] === undefined) {
        toast.dataset["timed"] = "1";
        schedule(toast);
      }
    }
    trim(list);
  });
}
