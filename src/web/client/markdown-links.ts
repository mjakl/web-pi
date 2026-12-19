import { isSessionId } from "@core/sessions";
import { settledContent } from "./htmx.ts";

/**
 * Keep the literal query and fragment, and reject credentials and dot segments
 * that the browser's parsed origin and pathname would otherwise hide.
 */
function sessionPath(link: HTMLAnchorElement): string | undefined {
  const href = link.getAttribute("href") ?? "";
  const prefix = `${link.origin}/sessions/`;
  if (!href.startsWith(prefix)) return undefined;
  const [id] = href.slice(prefix.length).split(/[?#]/, 1);
  return isSessionId(id) ? href.slice(link.origin.length) : undefined;
}

/**
 * Remote images the reader loaded on this page. A settled run renders its
 * messages afresh, with their buttons, and these are shown again; a URL the
 * browser already requested reveals nothing new.
 */
const loadedImages = new Set<string>();

/**
 * Puts a remote image in place of the button that names it. Morphs leave the
 * loaded image alone: the message it belongs to does not change.
 */
function showImage(button: HTMLElement, holder: Element): void {
  const source = button.dataset["remoteImage"] ?? "";
  const image = document.createElement("img");
  image.src = source;
  image.alt = button.dataset["alt"] ?? "";
  const title = button.dataset["title"];
  if (title !== undefined) image.title = title;
  holder.setAttribute("hx-morph-skip", "");
  const link = holder.querySelector<HTMLElement>("[data-remote-image-link]");
  if (link) {
    const focused = document.activeElement === button;
    link.replaceChildren(image);
    link.hidden = false;
    button.remove();
    if (focused) link.focus();
  } else button.replaceWith(image);
  loadedImages.add(source);
}

/** The reader's click is the first request for a remote image. */
function loadRemoteImage(event: Event): void {
  const target = event.target;
  const button =
    target instanceof Element
      ? target.closest<HTMLElement>("[data-remote-image]")
      : null;
  const holder = button?.parentElement;
  if (!button || !holder) return;
  // Loading and navigation are sibling controls; this activation only loads.
  event.preventDefault();
  showImage(button, holder);
}

function restoreLoadedImages(): void {
  if (loadedImages.size === 0) return;
  for (const button of document.querySelectorAll<HTMLElement>(
    "[data-remote-image]",
  )) {
    const holder = button.parentElement;
    if (holder && loadedImages.has(button.dataset["remoteImage"] ?? ""))
      showImage(button, holder);
  }
}

export function setUpMarkdownLinks(): void {
  const origins = new Set(
    document.documentElement.dataset["sessionLinkOrigins"]?.split(","),
  );
  const enabled = origins.has(location.origin);
  const selector = enabled
    ? "a[data-markdown-link], a.tool-inline-url"
    : "a[data-markdown-link]";
  function updateLinks(root: Element): void {
    for (const link of [root, ...root.querySelectorAll(selector)]) {
      if (!(link instanceof HTMLAnchorElement) || !link.matches(selector))
        continue;
      const path =
        enabled && origins.has(link.origin) ? sessionPath(link) : undefined;
      if (path !== undefined) {
        // Rewrite the anchor itself so copying and modified clicks stay native.
        if (link.origin !== location.origin) link.href = location.origin + path;
        link.target = "_self";
      } else if (link.hasAttribute("data-markdown-link")) {
        link.target = link.origin === location.origin ? "_self" : "_blank";
      }
    }
  }

  document.addEventListener("click", loadRemoteImage);
  updateLinks(document.body);
  document.addEventListener("htmx:after:process", (event) => {
    if (event.target instanceof Element) updateLinks(event.target);
  });
  document.addEventListener("htmx:after:settle", (event) => {
    if (event.target instanceof Element) updateLinks(event.target);
    for (const element of settledContent(event)) updateLinks(element);
    restoreLoadedImages();
  });
}
