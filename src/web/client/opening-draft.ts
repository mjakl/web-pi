import { openDraft, saveDraftLater } from "./drafts.ts";

// A real text field (including paste and IME), but deliberately no form or
// send action. A superseded or failed pick keeps edits under its own ID.
export function openDestinationDraft(link: HTMLAnchorElement): void {
  const row = link.closest<HTMLElement>(".session-row:not(.is-inspection)");
  const id = row?.dataset["sessionId"];
  const chat = document.querySelector<HTMLElement>(
    ".chat-window[data-opening-session]",
  );
  if (
    !id ||
    !chat ||
    chat.dataset["openingSession"] !== id ||
    !chat.querySelector("#composer")
  )
    return;
  const draft = openDraft(id);
  const field = document.createElement("textarea");
  field.id = "opening-draft";
  field.className = "opening-draft";
  field.rows = 2;
  field.value = draft.text;
  field.placeholder = "Draft a message while opening…";
  field.setAttribute(
    "aria-label",
    `Draft for ${row?.querySelector(".session-title-text")?.textContent ?? id}`,
  );
  field.addEventListener("input", () => {
    draft.text = field.value;
    draft.revision++;
    saveDraftLater(draft);
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing)
      event.preventDefault();
  });
  chat.after(field);
  if (!matchMedia("(max-width: 640px), (pointer: coarse)").matches) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }
}
