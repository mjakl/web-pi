// The application shell's browser half: the theme, the two panel columns and
// their drag handles, the top-bar panels, the keyboard shortcuts, and the
// document title. Everything here belongs to the shell area; the sidebar's
// own behaviour is in sidebar.ts.

import { baseName } from "@core/file-types";
import { setUpRegion } from "./lifecycle.ts";
import { requestContext } from "./htmx.ts";
import { abortTurn, somethingOpen } from "./composer.ts";
import { dialogOpen, setUpDialogs } from "./dialogs.ts";
import { setUpExtensions } from "./extensions.ts";
import { setUpNotifications } from "./notify.ts";
import { setUpPreferences } from "./preferences.ts";
import { setUpPush } from "./push.ts";
import { setUpResize } from "./resize.ts";
import { setUpTheme } from "./theme.ts";
import { setUpToasts } from "./toasts.ts";
import { isTextEntry, setUpViewport } from "./viewport.ts";

const SIDEBAR_WIDTH_KEY = "web-pi-sidebar-width";
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 480;
const SIDEBAR_DEFAULT = 260;

function sidebar(): HTMLElement | null {
  return document.getElementById("session-sidebar");
}

/** The header survives renames, but a new main starts a fresh tab identity. */
function setUpTitle(main: HTMLElement, signal: AbortSignal): void {
  const session = main.dataset["sessionId"];
  const header = session
    ? document.querySelector<HTMLElement>("#top-bar .shell-session-title")
    : null;
  const folder =
    session || new URLSearchParams(location.search).has("cwd")
      ? baseName(main.dataset["cwd"] ?? "")
      : "";
  // setTitle lasts until the extension replaces it or we leave this session.
  let override: string | undefined;
  const update = () => {
    const title = header?.textContent.trim();
    if (header && title && header.title !== title) header.title = title;
    override =
      main.querySelector<HTMLElement>("#extension-title")?.dataset["title"] ??
      override;
    const next =
      override ?? [title, folder, "web-pi"].filter(Boolean).join(" - ");
    if (document.title !== next) document.title = next;
  };
  update();
  header?.addEventListener("htmx:after:settle", update, { signal });
  main
    .querySelector("#status")
    ?.addEventListener("htmx:after:settle", update, { signal });
}

export function closeMobileSidebar(): void {
  if (matchMedia("(max-width: 640px)").matches) setSidebarOpen(false);
}

function setSidebarOpen(open: boolean, moveFocus = false): void {
  const element = sidebar();
  if (!element) return;
  const restore =
    !open && (moveFocus || element.contains(document.activeElement));
  element.inert = !open;
  element.classList.toggle("sidebar-open", open);
  element.classList.toggle("sidebar-closed", !open);
  const toggle = document.getElementById("sidebar-toggle");
  toggle?.setAttribute("aria-expanded", String(open));
  if (toggle) toggle.title = open ? "Hide sidebar" : "Show sidebar";
  const openIcon = toggle?.querySelector<HTMLElement>(
    "[data-sidebar-open-icon]",
  );
  const closedIcon = toggle?.querySelector<HTMLElement>(
    "[data-sidebar-closed-icon]",
  );
  if (openIcon) openIcon.hidden = !open;
  if (closedIcon) closedIcon.hidden = open;
  const backdrop = document.querySelector<HTMLElement>(
    ".sidebar-overlay-backdrop",
  );
  backdrop?.classList.toggle("is-open", open);
  const handle = document.querySelector<HTMLElement>(".sidebar-resize-handle");
  if (handle) handle.hidden = !open;
  if (restore) toggle?.focus({ preventScroll: true });
  else if (open && moveFocus)
    element
      .querySelector<HTMLElement>("button:not(:disabled), a[href]")
      ?.focus({ preventScroll: true });
}

/**
 * The drawer starts closed on a phone. `.sidebar-mobile-pending` holds it off
 * screen until this runs, so the first paint never slides it away.
 */
function mountSidebar(element: HTMLElement, signal: AbortSignal): void {
  const mobile = matchMedia("(max-width: 640px)");
  setSidebarOpen(!mobile.matches);
  // When rotating back to portrait, the adjacent column becomes an overlay.
  // Don't let it cover a draft that still has the keyboard.
  mobile.addEventListener(
    "change",
    () => {
      if (
        mobile.matches &&
        document.activeElement?.matches("#composer-text, .opening-draft")
      )
        setSidebarOpen(false);
    },
    { signal },
  );
  element.classList.remove("sidebar-mobile-pending");
}

function mountSidebarResize(handle: HTMLElement, signal: AbortSignal): void {
  setUpResize(
    {
      handle,
      storageKey: SIDEBAR_WIDTH_KEY,
      property: "--sidebar-width",
      min: SIDEBAR_MIN,
      max: () => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, innerWidth - 320)),
      fallback: () => SIDEBAR_DEFAULT,
      // Anchored to the left edge: the width is the pointer's own x.
      widthAt: (clientX) => clientX,
    },
    signal,
  );
}

/**
 * The narrow-phone toolbar: the three tabs live behind the "more" button and
 * slide in over the bar, as pi-web's `mobileToolbarMoreOpen` does.
 */
function mountMobileToolbar(button: HTMLElement, signal: AbortSignal): void {
  const tabs = document.getElementById("top-bar-tabs");
  if (!tabs) return;
  const closed = button.querySelector<HTMLElement>("[data-more-closed-icon]");
  const open = button.querySelector<HTMLElement>("[data-more-open-icon]");
  const paint = (showing: boolean): void => {
    tabs.toggleAttribute("data-open", showing);
    button.setAttribute("aria-expanded", String(showing));
    button.title = showing ? "Close" : "More controls";
    button.setAttribute("aria-label", showing ? "Close" : "More controls");
    if (closed) closed.hidden = showing;
    if (open) open.hidden = !showing;
  };
  paint(false);
  button.addEventListener(
    "click",
    () => {
      paint(!tabs.hasAttribute("data-open"));
    },
    { signal },
  );
}

/** The branches header stays mounted while each opening fetches a fresh list. */
function mountBranches(panel: HTMLElement, signal: AbortSignal): void {
  const list = panel.querySelector("#branch-list");
  if (!list) return;
  panel.addEventListener(
    "htmx:config:request",
    (event) => {
      const ctx = requestContext(event);
      if (ctx.sourceElement !== panel) return;
      const leaf =
        document.querySelector<HTMLElement>("main")?.dataset["savedLeaf"];
      if (leaf !== undefined && ctx.request.body instanceof FormData)
        ctx.request.body.set("savedLeaf", leaf);
      list.textContent = "Loading branches…";
    },
    { signal },
  );
  panel.addEventListener(
    "htmx:before:request",
    (event) => {
      // Let even a refused send/history guard show its toast above the page.
      if (requestContext(event).request.method === "POST") panel.hidePopover();
    },
    { signal },
  );
  panel.addEventListener(
    "htmx:finally:request",
    (event) => {
      const ctx = requestContext(event);
      if (
        ctx.sourceElement === panel &&
        !ctx.request.signal.aborted &&
        (!ctx.response?.raw.ok ||
          ctx.response.headers.get("HX-Reswap") === "none")
      )
        list.textContent =
          "Could not load branches. Close and reopen to try again.";
    },
    { signal },
  );
}

/**
 * System, Tools and Session info are popovers that fetch their content as
 * they open. Closing one empties it, so the next opening never shows the last
 * answer, and what a panel answered tints its tab's icon, as the session
 * state does in pi-web: a prompt or an active tool.
 */
function setUpTopPanels(): void {
  setUpRegion("#branches-panel", mountBranches);
  // Popover toggle events do not bubble.
  document.addEventListener(
    "toggle",
    (event) => {
      const panel = event.target;
      if (!(panel instanceof HTMLElement) || !panel.matches(".shell-top-panel"))
        return;
      if (panel.id === "branches-panel") {
        if (event.newState === "open")
          panel.querySelector("button")?.focus({ preventScroll: true });
      } else if (event.newState === "closed") panel.replaceChildren();
    },
    true,
  );
  document.addEventListener("htmx:after:settle", (event) => {
    const panel =
      event.target instanceof Element
        ? event.target.closest(".shell-top-panel")
        : null;
    if (!panel || panel.id === "branches-panel") return;
    const loaded =
      panel.querySelector(".system-prompt-text, .tool-definitions-item") !==
      null;
    document
      .querySelector(`[popovertarget="${panel.id}"]`)
      ?.toggleAttribute("data-panel-loaded", loaded);
  });
}

function setUpShortcuts(): void {
  // The drawer covers the composer, which also handles Escape. Give native
  // dialogs/popovers and the higher file overlay first refusal.
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        !sidebar()?.classList.contains("sidebar-open") ||
        !matchMedia("(max-width: 640px)").matches ||
        somethingOpen() ||
        document.querySelector("#file-panel.right-panel-open")
      )
        return;
      event.preventDefault();
      setSidebarOpen(false, true);
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    // Escape inside a field is the composer's: it closes a menu first.
    if (event.key === "Escape") {
      if (
        !event.defaultPrevented &&
        !event.repeat &&
        !event.isComposing &&
        !isTextEntry(event.target) &&
        !somethingOpen()
      )
        abortTurn();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key === "k") {
      event.preventDefault();
      if (dialogOpen()) return;
      // The link swaps the session region, keeping attachments and streams
      // that a page load would drop.
      const link = document.querySelector<HTMLAnchorElement>(
        "a[data-session-link]",
      );
      if (link) link.click();
      else location.assign("/new");
    }
  });
}

/** How long pi-web leaves a copy button showing its check mark. */
const COPIED_MS = 1400;

/**
 * The copy buttons of the session info panel. They hold both icons, so the
 * swap is a `hidden` flip rather than a text replacement.
 */
function setUpSessionCopy(): void {
  setUpRegion("[data-session-copy]", (button, signal) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
      },
      { once: true },
    );
    button.addEventListener(
      "click",
      () => {
        const value = button.dataset["sessionCopy"];
        if (value === undefined) return;
        const idle = button.querySelector<HTMLElement>("[data-copy-idle]");
        const done = button.querySelector<HTMLElement>("[data-copy-done]");
        void navigator.clipboard.writeText(value).then(() => {
          if (signal.aborted) return;
          if (idle) idle.hidden = true;
          if (done) done.hidden = false;
          button.classList.add("is-copied");
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (idle) idle.hidden = false;
            if (done) done.hidden = true;
            button.classList.remove("is-copied");
          }, COPIED_MS);
        }, noop);
      },
      { signal },
    );
  });
}

function noop(): void {
  // A browser that refuses the clipboard leaves the value on screen to select.
}

/** The three example sources under the Add plugin form fill the field. */
function setUpPluginExamples(): void {
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const example = target.closest<HTMLElement>("[data-plugin-example]")
      ?.dataset["pluginExample"];
    if (example === undefined) return;
    const field = document.querySelector<HTMLInputElement>("#plugin-source");
    if (field) field.value = example;
  });
}

function mountModelSettings(form: HTMLElement, signal: AbortSignal): void {
  const status = form.querySelector<HTMLElement>("[data-model-status]");
  const refresh = form.querySelector<HTMLButtonElement>("[data-model-refresh]");
  const defaults = form.querySelector<HTMLButtonElement>('[name="defaults"]');
  const usingAll = defaults?.disabled;
  const filter = form.querySelector<HTMLInputElement>("#settings-model-filter");
  const groups = [
    ...form.querySelectorAll<HTMLElement>("[data-model-provider]"),
  ];
  const sections = [
    ...form.querySelectorAll<HTMLElement>("[data-model-section]"),
  ];
  const updateVisibility = () => {
    const query = filter?.value.trim().toLocaleLowerCase() ?? "";
    let count = 0;
    for (const group of groups) {
      let visible = 0;
      for (const row of group.querySelectorAll<HTMLElement>(
        "[data-model-search]",
      )) {
        row.hidden = !(row.dataset["modelSearch"] ?? "")
          .toLocaleLowerCase()
          .includes(query);
        if (!row.hidden) visible++;
      }
      group.hidden = visible === 0;
      count += visible;
    }
    for (const section of sections) {
      section.hidden = !groups.some(
        (group) => section.contains(group) && !group.hidden,
      );
    }
    const divider = form.querySelector<HTMLElement>("[data-model-divider]");
    if (divider) divider.hidden = sections.some((section) => section.hidden);
    const empty = form.querySelector<HTMLElement>("[data-model-empty]");
    if (empty) empty.hidden = count > 0;
  };
  let refreshing = false;
  form.addEventListener(
    "htmx:before:request",
    (event) => {
      const body = requestContext(event).request.body;
      refreshing =
        (body instanceof FormData || body instanceof URLSearchParams) &&
        body.get("refresh") === "1";
      if (refreshing && status) status.textContent = "Refreshing catalogs…";
    },
    { signal },
  );
  form.addEventListener(
    "htmx:error",
    () => {
      if (refreshing && status)
        status.textContent = "Could not refresh catalogs. Try again.";
    },
    { signal },
  );
  form.addEventListener(
    "change",
    (event) => {
      const checkbox = event.target;
      if (!(checkbox instanceof HTMLInputElement) || checkbox.name !== "model")
        return;
      const selected = form.querySelectorAll(
        'input[name="model"]:checked',
      ).length;
      if (!selected) {
        checkbox.checked = true;
        const status = form.querySelector<HTMLElement>("[data-model-status]");
        if (status)
          status.textContent =
            "Keep at least one model selected, or choose Use all models.";
      }
      const row = checkbox.closest<HTMLElement>("[data-model-search]");
      const group = row?.closest<HTMLElement>("[data-model-provider]");
      const section = sections.find(
        (section) =>
          section.dataset["modelSection"] === String(checkbox.checked),
      );
      const destination = groups.find(
        (candidate) =>
          section?.contains(candidate) &&
          candidate.dataset["modelProvider"] ===
            group?.dataset["modelProvider"],
      );
      if (row && destination && destination !== group) {
        const name = row.querySelector("strong")?.textContent ?? "";
        const next = [
          ...destination.querySelectorAll("[data-model-search]"),
        ].find(
          (candidate) =>
            name.localeCompare(
              candidate.querySelector("strong")?.textContent ?? "",
            ) < 0,
        );
        const focused = document.activeElement === checkbox;
        destination.insertBefore(row, next ?? null);
        updateVisibility();
        if (focused) checkbox.focus({ preventScroll: true });
      }
      const save = form.querySelector<HTMLButtonElement>("[data-model-save]");
      if (save) save.disabled = false;
      const dirty = [
        ...form.querySelectorAll<HTMLInputElement>('input[name="model"]'),
      ].some((input) => input.checked !== input.defaultChecked);
      if (defaults && usingAll) defaults.disabled = !dirty;
      if (refresh) refresh.disabled = dirty;
      if (status && selected)
        status.textContent = dirty
          ? "Save your selection before refreshing catalogs."
          : "";
    },
    { signal },
  );
  // Filtering is local. Enter in a search field would otherwise activate
  // the form's first submit button and write global model preferences.
  filter?.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    },
    { signal },
  );
  filter?.addEventListener("input", updateVisibility, { signal });
}

export function setUpShell(): void {
  setUpRegion(".settings-models", mountModelSettings);
  setUpTheme();
  setUpRegion("main", setUpTitle);
  setUpPreferences();
  setUpDialogs();
  setUpRegion("#session-sidebar", mountSidebar);
  setUpRegion("#sidebar-toggle", () => {
    setSidebarOpen(sidebar()?.classList.contains("sidebar-open") ?? false);
  });
  setUpRegion(".sidebar-resize-handle", mountSidebarResize);
  setUpRegion("#mobile-toolbar-more", mountMobileToolbar);
  setUpTopPanels();
  setUpShortcuts();
  setUpToasts();
  setUpViewport();
  setUpSessionCopy();
  setUpPluginExamples();
  setUpExtensions();
  setUpNotifications();
  setUpPush();
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#page-refresh")) location.reload();
    else if (target.closest("#sidebar-toggle")) {
      setSidebarOpen(
        !(sidebar()?.classList.contains("sidebar-open") ?? false),
        event.detail === 0 || matchMedia("(max-width: 640px)").matches,
      );
    } else if (target.closest(".sidebar-overlay-backdrop"))
      setSidebarOpen(false, true);
  });
}
