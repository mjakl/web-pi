import {
  bashCommand,
  buildAtInsertText,
  cycleHistory,
  exactBuiltin,
  inputHistory,
  parseBuiltin,
  skillsConflict,
} from "@core/composer";
import { skillSelections } from "@core/skill-prompt";
import { setUpAtCompletion } from "./at-complete.ts";
import { dialogOpen } from "./dialogs.ts";
import { setUpDictation } from "./dictation.ts";
import { draftKey, setUpDrafts } from "./drafts.ts";
import type { HtmxRequestCtx } from "htmx.org";
import {
  menuEndpoints,
  replaceRange,
  setComposerValue,
  textarea,
} from "./editor.ts";
import { setUpRegion } from "./lifecycle.ts";
import { setUpImages } from "./images.ts";
import { requestContext } from "./htmx.ts";
import { navigationIntent } from "./navigation.ts";
import { setUpSlashMenu } from "./slash-menu.ts";
import { setUpSkills } from "./skills.ts";
import {
  focusSessionInput,
  setUpSessionInputFocus,
} from "./session-input-focus.ts";
import { showToast } from "./toasts.ts";
import { COMPOSER_ACTION_SHAPES, type ComposerAction } from "@web/views/icons";

// Everything the composer cannot ask the server for: which key does what, the
// attachment previews, the local file index, and the draft in localStorage.

const COMPOSITION_GRACE_MS = 100;

/** The four states of pi-web's primary button; views/icons.tsx draws them. */
const ACTIONS: Record<ComposerAction, { label: string; title: string }> = {
  send: { label: "Send", title: "Send" },
  stop: { label: "Stop agent", title: "Stop agent" },
  steer: {
    label: "Steer",
    title: "Interrupt the current run and inject this message now",
  },
  followup: {
    label: "Queue",
    title: "Queue after the agent finishes (Option/Alt)",
  },
};

/** Alt turns steer into follow-up while it is down, as pi-web does. */
let altHeld = false;

/**
 * What Escape closes before it may stop the turn: the browser closes a dialog
 * or popover only after the key's listeners have run, so it is still open.
 */
export function somethingOpen(): boolean {
  return dialogOpen() || document.querySelector(":popover-open") !== null;
}

export function abortTurn(): void {
  // Only a page with a composer can run a turn: an inspection-only or other
  // read-only page names its session too, and would only be refused.
  const id =
    document.querySelector<HTMLElement>("#composer")?.dataset["sessionId"];
  if (id) void fetch(`/sessions/${id}/abort`, { method: "POST" });
}

function narrowScreen(): boolean {
  return matchMedia("(max-width: 640px)").matches;
}

/** Enter sends on a desktop; a phone keyboard needs a modifier. */
function isSendShortcut(event: KeyboardEvent): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  return event.ctrlKey || event.metaKey || event.altKey || !narrowScreen();
}

let composerSetUp = false;
const submissions = new WeakMap<HtmxRequestCtx, (accepted: boolean) => void>();

function finishSubmission(ctx: HtmxRequestCtx, accepted: boolean): void {
  const finish = submissions.get(ctx);
  submissions.delete(ctx);
  finish?.(accepted);
}

export function setUpComposer(): void {
  if (composerSetUp) return;
  composerSetUp = true;
  setUpSessionInputFocus();
  // Confirmation belongs to the submitting draft even after its form leaves.
  // This runs before navigation suppresses a detached response's UI effects.
  document.addEventListener("htmx:before:response", (event) => {
    const ctx = requestContext(event);
    if (
      ctx.response &&
      ctx.response.status >= 200 &&
      ctx.response.status < 300 &&
      ctx.response.headers.get("X-Web-Pi-Submission") === "accepted"
    )
      finishSubmission(ctx, true);
  });
  // A rejection, cancellation, or transport failure may have no acceptance event.
  document.addEventListener("htmx:finally:request", (event) => {
    finishSubmission(requestContext(event), false);
  });
  // The file panel's `@` buttons put a path into the composer.
  document.body.addEventListener("click", (event) => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-mention]",
    );
    const area = textarea();
    if (!chip || !area) return;
    const path = chip.dataset["mention"] ?? "";
    if (path === "") return;
    const isDir = chip.dataset["mentionDir"] === "1";
    const insert = buildAtInsertText({ path, isDir }, false);
    const caret = area.selectionStart;
    replaceRange(area, caret, area.selectionEnd, insert.text, insert.caret);
  });

  setUpModelMenu();
  setUpShelf();
  setUpRegion("#composer", mountComposer);
}

function mountComposer(form: HTMLElement, signal: AbortSignal): void {
  const textarea = () =>
    form.querySelector<HTMLTextAreaElement>("#composer-text");
  const sessionId = form.dataset["sessionId"] ?? null;
  const cwd = form.dataset["cwd"] ?? null;
  const endpoints = menuEndpoints(form as HTMLFormElement);
  const slash = setUpSlashMenu(endpoints, form, signal);
  const at = setUpAtCompletion(endpoints, form, signal);
  const images = setUpImages(
    () => {
      shellHint(textarea()?.value ?? "");
      syncAction();
    },
    form,
    signal,
    draftKey(sessionId, cwd),
    textarea()?.hasAttribute("data-restored-draft") === true,
  );

  /**
   * pi-web's primary button: send when idle, steer or follow-up while a turn
   * runs, stop when there is nothing to send. Alt swaps steer for follow-up,
   * which is a state of the keyboard, so it cannot come from the server.
   */
  const syncAction = (): void => {
    const button = form.querySelector<HTMLButtonElement>(
      ".composer-action-primary",
    );
    if (!button) return;
    const filled =
      (textarea()?.value.trim() ?? "") !== "" ||
      images.count() > 0 ||
      skills.count() > 0;
    const running = form.hasAttribute("data-running");
    const action: ComposerAction = !running
      ? "send"
      : form.hasAttribute("data-bash-running")
        ? "stop"
        : filled
          ? altHeld
            ? "followup"
            : "steer"
          : "stop";
    if (button.dataset["action"] !== action) {
      button.dataset["action"] = action;
      const svg = button.querySelector("svg");
      if (svg) svg.innerHTML = COMPOSER_ACTION_SHAPES[action];
      button.setAttribute("aria-label", ACTIONS[action].label);
      button.title = ACTIONS[action].title;
    }
    button.dataset["behavior"] = action === "followup" ? "followUp" : "steer";
    button.disabled = !running && !filled;
  };
  const cancelDictation = setUpDictation(form, signal);
  const drafts = setUpDrafts(sessionId, cwd, textarea, signal);
  const skills = setUpSkills(form, syncAction, signal);
  syncAction();

  let cycle: number | null = null;
  let compositionEndedAt = -Infinity;
  let composing = false;

  function history() {
    return inputHistory(
      [...document.querySelectorAll<HTMLElement>("[data-user-text]")].map(
        (element) => ({
          text: element.textContent ?? "",
          // Older history has text only.
          skills: element.hasAttribute("data-user-skills")
            ? (skillSelections(element.dataset["userSkills"]) ?? [])
            : undefined,
        }),
      ),
    );
  }

  function shellHint(value: string): void {
    const hint = form.querySelector<HTMLElement>("#shell-hint");
    if (!hint) return;
    const shell = images.count() === 0 ? bashCommand(value) : null;
    hint.hidden = shell === null;
    hint.textContent = shell
      ? shell.excluded
        ? "Shell · output stays local"
        : "Shell · output sent to model"
      : "";
  }

  function onInput(): void {
    const area = textarea();
    if (!area) return;
    cycle = null;
    slash.refresh();
    at.refresh();
    shellHint(area.value);
    drafts.save(area.value);
    syncAction();
  }

  function clearComposer(): void {
    const area = textarea();
    if (area) setComposerValue(area, "");
    images.clear();
    drafts.clear();
    skills.restore([]);
    slash.close();
    at.close();
    cycle = null;
    shellHint("");
  }

  let copying = false;

  async function copyAnswer(): Promise<void> {
    if (copying) return;
    if (!sessionId) {
      showToast("No answer to copy yet.", "warning");
      return;
    }
    const version = drafts.version();
    const intent = navigationIntent();
    const current = () =>
      navigationIntent() === intent &&
      !signal.aborted &&
      form.isConnected &&
      drafts.version() === version &&
      textarea()?.value.trim() === "/copy" &&
      images.count() === 0 &&
      skills.count() === 0;
    copying = true;
    let failure = "Could not load the answer to copy.";
    try {
      const response = await fetch(
        `/sessions/${sessionId}/last-assistant-text`,
        { signal },
      );
      if (!response.ok) throw new Error("Answer lookup failed");
      const text = await response.text();
      if (!current()) return;
      if (!text) {
        showToast("No answer to copy yet.", "warning");
        return;
      }
      failure = "Could not reach the clipboard.";
      await navigator.clipboard.writeText(text);
      if (!current()) return;
      showToast("Answer copied.", "info");
      // Clear only this command, never attachments added while copying.
      drafts.clear(version);
    } catch {
      if (current()) showToast(failure);
    } finally {
      copying = false;
    }
  }

  /** These commands never submit a model prompt. */
  function runLocalBuiltin(value: string): boolean {
    if (images.count() > 0 || skills.count() > 0) return false;
    if (value === "/session") {
      const trigger = document.querySelector<HTMLElement>("#stats-trigger");
      if (!sessionId || !trigger) {
        showToast(
          "Send a request first to view session statistics.",
          "warning",
        );
        return true;
      }
      trigger.click();
      clearComposer();
      return true;
    }
    if (value === "/copy") {
      void copyAnswer();
      return true;
    }
    return false;
  }

  const setBehavior = (behavior: "steer" | "followUp"): void => {
    const field = form.querySelector<HTMLInputElement>("#composer-behavior");
    if (field) field.value = behavior;
  };

  function incompatibleSelection(): boolean {
    const conflict =
      skills.count() > 0 ? skillsConflict(textarea()?.value ?? "") : undefined;
    if (conflict) showToast(conflict, "warning");
    return conflict !== undefined;
  }

  const submit = (behavior: "steer" | "followUp"): void => {
    const area = textarea();
    if (!area || incompatibleSelection()) return;
    if (runLocalBuiltin(area.value.trim())) return;
    setBehavior(behavior);
    slash.close();
    at.close();
    (form as HTMLFormElement).requestSubmit();
  };

  // The primary button goes through the same path as the keyboard: the
  // delivery mode is a hidden field, and a built-in that never leaves the
  // browser must not be posted as a prompt. With nothing to send while a turn
  // runs, the same button stops the agent instead.
  form.addEventListener(
    "click",
    (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-behavior]",
      );
      if (button?.dataset["action"] === "stop") {
        event.preventDefault();
        abortTurn();
        return;
      }
      const behavior = button?.dataset["behavior"];
      if (behavior !== "steer" && behavior !== "followUp") return;
      const area = textarea();
      if (
        incompatibleSelection() ||
        (area && runLocalBuiltin(area.value.trim()))
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      setBehavior(behavior);
      slash.close();
      at.close();
    },
    { signal },
  );
  // The toolbar's own fields (the model filter, the reasoning select) are in
  // the form too; only the textarea is the draft.
  form.addEventListener(
    "input",
    (event) => {
      if (event.target === textarea()) onInput();
    },
    { signal },
  );
  form.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    { signal },
  );
  form.addEventListener(
    "compositionend",
    () => {
      composing = false;
      compositionEndedAt = Date.now();
    },
    { signal },
  );

  form.addEventListener(
    "keydown",
    (event) => {
      const area = textarea();
      if (!area || event.target !== area) return;
      // oxlint-disable-next-line typescript/no-deprecated -- IMEs can report 229 without isComposing.
      if (composing || event.isComposing || event.keyCode === 229) return;
      const sendNow = isSendShortcut(event);
      // An IME confirmation must not complete a menu or run an exact command.
      if (sendNow && Date.now() - compositionEndedAt < COMPOSITION_GRACE_MS) {
        event.preventDefault();
        return;
      }

      const empty = area.value.trim() === "";
      if (
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        (cycle !== null || (event.key === "ArrowUp" && empty))
      ) {
        const past = history();
        if (past.length > 0) {
          event.preventDefault();
          slash.close();
          at.close();
          const step = cycleHistory(
            past.map((entry) => entry.text),
            cycle,
            event.key === "ArrowUp" ? "up" : "down",
          );
          const entry =
            step.cycle === null
              ? undefined
              : past[past.length - 1 - step.cycle];
          cancelDictation();
          setComposerValue(area, entry?.text ?? "");
          skills.restore(entry?.skills ?? []);
          cycle = step.cycle;
          return;
        }
      }

      // A fully typed built-in runs on Enter instead of completing the menu.
      if (sendNow && exactBuiltin(area.value) !== undefined) {
        event.preventDefault();
        submit(event.altKey ? "followUp" : "steer");
        return;
      }
      if (slash.handleKey(event, sendNow)) return;
      if (at.handleKey(event, sendNow)) return;
      if (sendNow) {
        event.preventDefault();
        submit(event.altKey ? "followUp" : "steer");
        return;
      }
      if (event.key === "Escape" && !somethingOpen()) {
        event.preventDefault();
        abortTurn();
      }
    },
    { signal },
  );

  form.addEventListener(
    "htmx:before:request",
    (event) => {
      if (event.target !== form) return;
      const ctx = requestContext(event);
      const text = textarea()?.value ?? "";
      const body = ctx.request?.body;
      if (
        sessionId &&
        parseBuiltin(text.trim())?.name === "compact" &&
        body instanceof FormData &&
        body.get("text") === text &&
        images.count() === 0 &&
        skills.count() === 0
      ) {
        // HTMX has captured the text, but the reply waits for compaction to finish.
        drafts.clear();
        const clearedVersion = drafts.version();
        submissions.set(ctx, (accepted) => {
          if (!accepted && images.count() === 0 && skills.count() === 0)
            drafts.replace(text, clearedVersion);
        });
        return;
      }
      const textVersion = drafts.version();
      const clearSubmittedSkills = skills.submitted();
      const clearSubmittedImages = images.submitted();
      submissions.set(ctx, (accepted) => {
        if (!accepted) return;
        drafts.clear(textVersion);
        clearSubmittedSkills();
        clearSubmittedImages();
        if (!signal.aborted) {
          slash.close();
          at.close();
          cycle = null;
          syncAction();
        }
      });
    },
    { signal },
  );

  form.addEventListener(
    "htmx:error",
    (event) => {
      if (event.target !== form) return;
      showToast(
        requestContext(event).response?.headers.get("X-Web-Pi-Submission") ===
          "accepted"
          ? "Submission accepted, but the view could not refresh."
          : "Could not confirm submission. Check the conversation before sending again.",
      );
    },
    { signal },
  );

  /**
   * The state of the session, as the stream last reported it, mirrored onto
   * the form: the primary button, the shell hint and pi-web's disabled model
   * selector all read it, and CSS keys on it too.
   */
  const mirrorRunning = (): void => {
    const state = document.querySelector("#session-state");
    const running =
      state?.hasAttribute("data-running") === true ||
      state?.hasAttribute("data-bash-running") === true;
    form.toggleAttribute("data-running", running);
    form.toggleAttribute(
      "data-bash-running",
      state?.hasAttribute("data-bash-running") === true,
    );
    // pi-web locks the selector while a turn or a compaction runs. The server
    // renders that too, but only when the pick itself changed.
    const locked = running || state?.hasAttribute("data-compacting") === true;
    const selector = form.querySelector("#model-selector");
    selector?.classList.toggle("is-disabled", locked);
    for (const control of selector?.querySelectorAll<
      HTMLButtonElement | HTMLSelectElement
    >("#model-trigger, .composer-thinking-field select") ?? []) {
      control.disabled = locked || control.hasAttribute("data-unavailable");
    }
    const note = form.querySelector<HTMLElement>("#composer-running-note");
    if (note) note.textContent = running ? "Agent running" : "";
    syncAction();
  };
  document.body.addEventListener(
    "htmx:after:settle",
    (swap) => {
      const target = swap.target;
      if (!(target instanceof Element)) return;
      if (target.closest("#status")) mirrorRunning();
      // A recall or a rewind hands back a new textarea, and replacing an
      // element fires no input event: the button and the hint would go stale.
      if (target.contains(textarea())) onInput();
    },
    { signal },
  );

  // Alt is held down, not clicked: pi-web watches the key itself so the icon
  // changes before the press lands.
  const modifier = (event: KeyboardEvent): void => {
    const held =
      event.altKey && !event.getModifierState("AltGraph") && !event.isComposing;
    if (held === altHeld) return;
    altHeld = held;
    syncAction();
  };
  const clearModifier = (): void => {
    if (!altHeld) return;
    altHeld = false;
    syncAction();
  };
  addEventListener("keydown", modifier, { signal });
  addEventListener("keyup", modifier, { signal });
  addEventListener("blur", clearModifier, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) clearModifier();
    },
    { signal },
  );

  setUpDropZone(images, signal);
  mirrorRunning();
  onInput();
  focusSessionInput(textarea(), signal);
}

const COMPOSER_MENUS = new Set(["model-menu", "composer-controls"]);

/**
 * The filter above the model list, and what the browser does not do for a
 * popover: tell its trigger that it is open. Both are delegated, because a
 * model pick swaps the whole selector, menu and all, for the server's answer.
 * `toggle` does not bubble, so this listens in the capture phase.
 */
function setUpModelMenu(): void {
  const filterList = (query: string): void => {
    const menu = document.getElementById("model-menu");
    for (const group of menu?.querySelectorAll<HTMLElement>(
      "[data-provider]",
    ) ?? []) {
      let shown = 0;
      for (const option of group.querySelectorAll<HTMLElement>(
        "[data-model-name]",
      )) {
        const match = (option.dataset["modelName"] ?? "")
          .toLowerCase()
          .includes(query);
        option.hidden = !match;
        if (match) shown += 1;
      }
      group.hidden = shown === 0;
    }
  };
  document.addEventListener(
    "toggle",
    (event) => {
      const menu = event.target;
      if (!(menu instanceof HTMLElement) || !COMPOSER_MENUS.has(menu.id))
        return;
      const open =
        (event as unknown as { newState?: string }).newState === "open";
      document
        .querySelector(`[popovertarget="${menu.id}"]`)
        ?.setAttribute("aria-expanded", String(open));
      // A closed menu must not open again on yesterday's filter.
      const filter = menu.querySelector<HTMLInputElement>("#model-filter");
      if (!open && filter) {
        filter.value = "";
        filterList("");
      }
    },
    true,
  );
  document.body.addEventListener("change", (event) => {
    const select = event.target;
    if (
      !(select instanceof HTMLSelectElement) ||
      select.name !== "display-thinking"
    )
      return;
    const selector = select.closest(".model-selector");
    const override = selector?.querySelector<HTMLInputElement>(
      'input[name="thinking"]',
    );
    if (override) override.value = select.value;
    const detail = selector?.querySelector(".composer-model-detail");
    if (detail)
      detail.textContent =
        select.selectedOptions[0]?.textContent ?? select.value;
  });
  document.body.addEventListener("input", (event) => {
    const filter = event.target;
    if (!(filter instanceof HTMLInputElement) || filter.id !== "model-filter") {
      return;
    }
    filterList(filter.value.trim().toLowerCase());
  });
}

/** pi-web's drop overlay: the whole chat window takes attachments. */
function setUpDropZone(
  images: { add(files: readonly File[]): void },
  signal: AbortSignal,
): void {
  const pane = document.querySelector(".chat-window");
  const zone = pane?.querySelector<HTMLElement>(".chat-drop-zone");
  if (!pane || !zone) return;
  let depth = 0;
  signal.addEventListener(
    "abort",
    () => {
      zone.hidden = true;
    },
    { once: true },
  );
  const show = (open: boolean): void => {
    depth = open ? depth : 0;
    zone.hidden = !open;
  };
  pane.addEventListener(
    "dragenter",
    (event) => {
      if (!(event as DragEvent).dataTransfer?.types.includes("Files")) return;
      depth += 1;
      show(true);
    },
    { signal },
  );
  pane.addEventListener(
    "dragover",
    (event) => {
      if (!(event as DragEvent).dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
    },
    { signal },
  );
  pane.addEventListener(
    "dragleave",
    () => {
      depth -= 1;
      if (depth <= 0) show(false);
    },
    { signal },
  );
  pane.addEventListener(
    "drop",
    (event) => {
      const files = [...((event as DragEvent).dataTransfer?.files ?? [])];
      show(false);
      if (files.length === 0) return;
      event.preventDefault();
      images.add(files);
    },
    { signal },
  );
}

/**
 * The extension shelf: which widget panel is open, kept across the stream's
 * re-renders, and the copy of the status line a phone reads in the composer's
 * menu, because the strip's own line is sr-only there.
 */
function setUpShelf(): void {
  // The reader's choice per session; null is "all closed", and that has to
  // survive the next render as much as an open panel does. A session the
  // reader has not chosen in follows the panel the server opens.
  const picks = new Map<string, string | null>();
  const owner = (): string =>
    document.querySelector<HTMLElement>("main")?.dataset["sessionId"] ?? "";
  const paint = (): void => {
    const shelf = document.getElementById("shelf");
    const panels = shelf?.querySelector<HTMLElement>(
      ".extension-widget-panels",
    );
    if (shelf && panels) {
      const open = picks.has(owner())
        ? picks.get(owner())
        : shelf.querySelector<HTMLElement>(
            '.extension-widget-trigger[aria-expanded="true"]',
          )?.dataset["widget"];
      let shown = false;
      for (const trigger of shelf.querySelectorAll<HTMLElement>(
        "button.extension-widget-trigger",
      )) {
        const key = trigger.dataset["widget"] ?? "";
        const expanded = key === open;
        trigger.setAttribute("aria-expanded", String(expanded));
        const panel = document.getElementById(
          trigger.getAttribute("aria-controls") ?? "",
        );
        if (panel) panel.hidden = !expanded;
        shown ||= expanded;
      }
      panels.hidden = !shown;
    }
    const line = document.querySelector("#shelf .extension-status-text");
    const copy = document.getElementById("shelf-mobile");
    const section = document.getElementById("composer-status-section");
    if (copy && section) {
      copy.innerHTML = line?.innerHTML ?? "";
      section.hidden = line === null;
    }
  };
  document.body.addEventListener("click", (event) => {
    const trigger = (event.target as HTMLElement).closest<HTMLElement>(
      "button.extension-widget-trigger",
    );
    if (!trigger) return;
    picks.set(
      owner(),
      trigger.getAttribute("aria-expanded") === "true"
        ? null
        : (trigger.dataset["widget"] ?? ""),
    );
    paint();
  });
  document.body.addEventListener("htmx:after:settle", (event) => {
    // The shelf can arrive on its own or inside a larger owner subtree.
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === "shelf" || target.querySelector("#shelf")) paint();
  });
  paint();
}
