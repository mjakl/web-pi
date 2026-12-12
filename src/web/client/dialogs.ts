import type { Htmx } from "htmx.org";
import { settledContent } from "./htmx.ts";
// Dialogs arrive as server-rendered `<dialog open>` elements, which already
// show without script. This upgrades them to real modals: backdrop, focus
// trap, top layer, and focus restore, all from the platform.

export function upgradeDialogs(root: ParentNode | Element = document): void {
  const found =
    root instanceof HTMLDialogElement && root.matches("dialog[data-modal]")
      ? [root]
      : [...root.querySelectorAll<HTMLDialogElement>("dialog[data-modal]")];
  for (const dialog of found) {
    if (dialog.dataset["upgraded"] === "1") continue;
    dialog.dataset["upgraded"] = "1";
    // `showModal` throws on an already-open dialog, so the server's `open`
    // attribute is dropped first. Not with `close()`: that queues a `close`
    // event which would fire after the listener below is attached and take
    // the dialog straight back out of the page.
    dialog.removeAttribute("open");
    const opener = document.activeElement;
    dialog.showModal();
    dialog.addEventListener("close", () => {
      dialog.remove();
      // The browser returns focus to the opener, unless the session stream
      // re-rendered it meanwhile: then its successor, found by id, takes it.
      if (opener?.id && !opener.isConnected)
        document.getElementById(opener.id)?.focus();
    });
    if (dialog.dataset["backdropClose"] === undefined) continue;
    dialog.addEventListener("click", (event) => {
      // Only the dialog box itself: a click on the panel inside it bubbles
      // here with the panel as its target.
      if (event.target === dialog) dialog.close();
    });
  }
}

/** Opens a dialog the server renders, as a control with `hx-get` would. */
export function openDialog(url: string): void {
  void (globalThis as { htmx?: Htmx }).htmx?.ajax("GET", url, {
    // A source inside main lets navigation reject a late response.
    source: "#dialogs",
    target: "#dialogs",
    swap: "innerHTML",
  });
}

export function dialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

export function setUpDialogs(): void {
  upgradeDialogs();
  document.body.addEventListener("htmx:after:settle", (event) => {
    const target = event.target;
    if (target instanceof Element) upgradeDialogs(target);
    for (const element of settledContent(event)) upgradeDialogs(element);
  });
}
