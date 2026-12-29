import { plural } from "@core/plural";
import type { Htmx, HtmxRequestCtx } from "htmx.org";
import { requestContext } from "./htmx.ts";
import { buildAtInsertText } from "@core/composer";
import { baseName, catppuccinIcon } from "@core/file-types";
import { somethingOpen } from "./composer.ts";
import { replaceRange, textarea } from "./editor.ts";
import { setUpRegion } from "./lifecycle.ts";
import { setUpResize } from "./resize.ts";
import { TAB_CLOSE_ICON, catppuccinIconUrl } from "@web/views/icons";

// The files area's browser half: how wide it is, which tabs are open, where
// each was scrolled, and the stream that tells the viewer its file moved.
// Everything the panel shows is rendered by the server; this decides what to
// ask for and keeps the reading position while it arrives.

const WIDTH_KEY = "web-pi-right-panel-width";
const MIN_WIDTH = 300;
const MAX_WIDTH = 1200;
const WATCH_GRACE_MS = 1000;

function htmx(): Htmx | undefined {
  return (globalThis as { htmx?: Htmx }).htmx;
}

function panel(): HTMLElement | null {
  return document.getElementById("file-panel");
}

/**
 * Which folder the files requests are about: the open session's, or the
 * picked one. Both live on `main`, which every navigation replaces.
 */
function scopeQuery(): string {
  const main = document.querySelector<HTMLElement>("main");
  const id = main?.dataset["sessionId"] ?? "";
  if (id !== "") return `session=${encodeURIComponent(id)}`;
  return `cwd=${encodeURIComponent(main?.dataset["cwd"] ?? "")}`;
}

/** Per-tab, in memory only: reopening web-pi starts with no tabs, as pi-web. */
type TabState = {
  mode: string;
  wrap: boolean;
  scrollTop: number;
  scrollLeft: number;
};

// Keep the actual server-rendered nodes (including processed mode buttons),
// not serialized live DOM to be parsed again. Bound both the number of open
// tabs retained and the size of each original fragment. Never park players,
// frames or images with their own resource lifetimes.
const MAX_SNAPSHOTS = 5;
const MAX_FRAGMENT_CHARS = 512 * 1024;
type Snapshot = { shell: HTMLElement; html: string };
const snapshots = new Map<string, Snapshot>();

function remember(path: string, snapshot: Snapshot): void {
  snapshots.delete(path);
  if (
    snapshot.html.length > MAX_FRAGMENT_CHARS ||
    snapshot.shell.dataset["path"] !== path ||
    snapshot.shell.querySelector(
      "iframe, img, audio, video, [data-remote-image]",
    )
  )
    return;
  snapshots.set(path, snapshot);
  if (snapshots.size > MAX_SNAPSHOTS) {
    const oldest = snapshots.keys().next().value;
    if (oldest !== undefined) snapshots.delete(oldest);
  }
}

const tabs = new Map<string, TabState>();
let active: string | null = null;
let tabScope = "";

// The shell (including the panel) survives session-region swaps. Even two
// sessions in the same folder can have different transcript grants.
function currentScope(): string {
  const main = document.querySelector<HTMLElement>("main");
  return JSON.stringify([main?.dataset["sessionId"], main?.dataset["cwd"]]);
}

function clearTabs(): void {
  cancelViewerRequest();
  disconnectWatch();
  panelOpener = undefined;
  snapshots.clear();
  tabs.clear();
  active = null;
}

function syncScope(): void {
  const scope = currentScope();
  if (tabScope === scope) return;
  tabScope = scope;
  clearTabs();
  renderTabs();
  emptyViewer();
  setOpen(false);
}

let viewerRequest: HtmxRequestCtx | null = null;

function cancelViewerRequest(): void {
  const previous = viewerRequest;
  viewerRequest = null;
  previous?.request.abort();
}

function viewerStatus(path: string, error = false): void {
  const host = document.getElementById("file-view");
  if (!host) return;
  const status = document.createElement("div");
  status.className = `file-viewer-empty file-viewer-status${error ? " is-error" : ""}`;
  status.role = "status";
  status.textContent = error
    ? `Could not load ${baseName(path)}. Open the file again to retry.`
    : `Loading ${baseName(path)}…`;
  status.title = path;
  if (error) host.removeAttribute("aria-busy");
  else host.setAttribute("aria-busy", "true");
  host.replaceChildren(status);
}

function isViewerRequest(ctx: HtmxRequestCtx): boolean {
  return (
    ctx.target.id === "file-view" &&
    new URL(ctx.request.action, document.baseURI).pathname === "/files/view"
  );
}

function currentViewerRequest(ctx: HtmxRequestCtx): boolean {
  return (
    ctx === viewerRequest &&
    tabScope === currentScope() &&
    ctx.target.isConnected &&
    !ctx.request.signal.aborted
  );
}

function defaultWidth(): number {
  return Math.min(640, Math.max(360, Math.round(innerWidth * 0.42)));
}

/**
 * The panel is a column beside the conversation at 960px and up, so it may
 * not grow past what leaves the transcript room to read; below that it
 * overlays and only the absolute cap applies.
 */
function maxWidth(): number {
  // The row the panel shares with the transcript, not the window: the
  // sidebar is a column of its own.
  const row =
    panel()?.parentElement?.getBoundingClientRect().width ?? innerWidth;
  const room = innerWidth >= 960 ? row - 420 : row;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, room));
}

function isOpen(): boolean {
  return panel()?.classList.contains("right-panel-open") ?? false;
}

let panelOpener: WeakRef<HTMLElement> | undefined;

function overlay(): boolean {
  return innerWidth < 960;
}

function closePanel(): void {
  setOpen(false);
  const opener = panelOpener?.deref();
  panelOpener = undefined;
  if (opener?.isConnected && !opener.closest("[hidden], [inert]")) {
    opener.focus({ preventScroll: true });
    if (document.activeElement === opener) return;
  }
  document.getElementById("file-panel-toggle")?.focus({ preventScroll: true });
}

function setOpen(open: boolean): void {
  const element = panel();
  if (!element) return;
  const opening = open && !isOpen();
  const focused = document.activeElement;
  if (opening) {
    panelOpener =
      focused instanceof HTMLElement && focused !== document.body
        ? new WeakRef(focused)
        : undefined;
  }
  element.inert = !open;
  const handle = document.querySelector<HTMLElement>(
    ".right-panel-resize-handle",
  );
  if (handle) handle.inert = !open;
  element.classList.toggle("right-panel-open", open);
  element.classList.toggle("right-panel-closed", !open);
  document.body.dataset["filePanel"] = open ? "open" : "closed";
  const toggle = document.getElementById("file-panel-toggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    // pi-web names the button for what the click does next (files.showPanel /
    // files.hidePanel), so the label flips with the panel.
    const label = open ? "Hide file panel" : "Show file panel";
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
  }
  if (opening && (overlay() || focused === toggle)) {
    (
      document.getElementById("active-file-tab") ??
      document.getElementById("file-panel-close")
    )?.focus({ preventScroll: true });
  }
  if (open) connectWatch();
  else disconnectWatch();
}

// --- Tabs ----------------------------------------------------------------

function tabBar(): HTMLElement | null {
  return document.getElementById("file-tabs");
}

/** The masked Catppuccin span the views render, built without JSX. */
function fileIcon(name: string): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = "catppuccin-file-icon";
  icon.ariaHidden = "true";
  icon.style.setProperty(
    "--catppuccin-icon",
    `url(${catppuccinIconUrl(catppuccinIcon(name))})`,
  );
  return icon;
}

/** pi-web's TabBar (components/TabBar.tsx), built in the browser. */
function renderTabs(): void {
  const bar = tabBar();
  if (!bar) return;
  const hadFocus = bar.contains(document.activeElement);
  bar.replaceChildren();
  bar.hidden = tabs.size === 0;
  const host = document.getElementById("file-view");
  if (active === null) {
    host?.removeAttribute("role");
    host?.removeAttribute("aria-labelledby");
    return;
  }
  host?.setAttribute("role", "tabpanel");
  host?.setAttribute("aria-labelledby", "active-file-tab");
  for (const path of tabs.keys()) {
    const selected = path === active;
    const label = baseName(path);
    const item = document.createElement("div");
    item.className = "file-tab-item";
    item.role = "presentation";
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "file-tab";
    tab.tabIndex = selected ? 0 : -1;
    if (selected) tab.id = "active-file-tab";
    tab.setAttribute("aria-controls", "file-view");
    tab.setAttribute("aria-keyshortcuts", "Delete");
    tab.role = "tab";
    tab.dataset["path"] = path;
    tab.setAttribute("aria-selected", selected ? "true" : "false");

    const icon = document.createElement("span");
    icon.className = "file-tab-icon";
    icon.append(fileIcon(label));

    const name = document.createElement("span");
    name.className = "file-tab-name";
    name.title = path;
    name.textContent = label;

    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.tabIndex = -1;
    close.dataset["path"] = path;
    close.dataset["close"] = "1";
    close.title = "Close (Delete)";
    close.setAttribute("aria-label", `Close ${label}`);
    close.innerHTML = TAB_CLOSE_ICON;

    tab.append(icon, name);
    item.append(tab, close);
    bar.append(item);
  }
  const selected = document.getElementById("active-file-tab");
  if (hadFocus) selected?.focus({ preventScroll: true });
  selected?.parentElement?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

function onTabKey(event: KeyboardEvent): void {
  const tab = event.target;
  if (!(tab instanceof HTMLElement) || !tab.matches("#file-tabs [role='tab']"))
    return;
  const path = tab.dataset["path"];
  if (!path) return;
  if (event.key === "Delete") {
    event.preventDefault();
    closeTab(path);
    return;
  }
  const paths = [...tabs.keys()];
  const index = paths.indexOf(path);
  let next: string | undefined;
  switch (event.key) {
    case "ArrowLeft":
      next = paths.at(index - 1);
      break;
    case "ArrowRight":
      next = paths[(index + 1) % paths.length];
      break;
    case "Home":
      next = paths[0];
      break;
    case "End":
      next = paths.at(-1);
      break;
    default:
      return;
  }
  event.preventDefault();
  if (next && next !== active) openFile(next);
}

function viewer(): HTMLElement | null {
  return document.querySelector("#file-view .file-viewer-shell");
}

function viewerBody(): HTMLElement | null {
  return document.querySelector("#file-view .file-viewer-content");
}

function saveActiveState(): void {
  if (active === null) return;
  const element = viewer();
  const state = tabs.get(active);
  if (!element || !state || element.dataset["path"] !== active) return;
  state.mode = element.dataset["mode"] ?? state.mode;
  const body = viewerBody();
  if (body) {
    state.scrollTop = body.scrollTop;
    state.scrollLeft = body.scrollLeft;
  }
}

function loadViewer(path: string): void {
  if (tabScope !== currentScope()) return;
  const state = tabs.get(path);
  // The same scope the tree is listed from: without a session the viewer
  // still needs the folder, for the relative path and the diff against HEAD.
  const query = new URLSearchParams(scopeQuery());
  query.set("path", path);
  const wanted = state?.mode;
  if (wanted !== undefined && wanted !== "") query.set("mode", wanted);
  const target = document.getElementById("file-view");
  if (!target) return;
  void htmx()?.ajax("GET", `/files/view?${query.toString()}`, {
    // HTMX queues by source, not target. Use #file-view:replace rather
    // than body's default queue, which drops the last of three rapid opens.
    source: target,
    target,
    swap: "innerHTML",
  });
}

function restoreViewer(): void {
  const element = viewer();
  if (!element) return;
  describeMedia(element);
  if (active === null) return;
  const state = tabs.get(active);
  if (!state) return;
  state.mode = element.dataset["mode"] ?? state.mode;
  applyWrap(state.wrap);
  const body = viewerBody();
  if (body) {
    body.scrollTop = state.scrollTop;
    body.scrollLeft = state.scrollLeft;
  }
  // Every mode switch and every change replaces the toolbar, so the live
  // indicator has to be re-lit from the stream that is already open.
  showWatching(watchConnected && watching === active);
}

/** pi-web re-renders the source with different inline styles; a class does. */
function applyWrap(wrap: boolean): void {
  const source = viewer()?.querySelector<HTMLElement>(".file-source-view");
  source?.classList.toggle("is-wrapped", wrap);
  const toggle = viewer()?.querySelector("[data-wrap-toggle]");
  toggle?.setAttribute("aria-pressed", wrap ? "true" : "false");
  const label = wrap ? "Disable word wrap" : "Enable word wrap";
  toggle?.setAttribute("title", label);
  toggle?.setAttribute("aria-label", label);
}

export function openFile(path: string, mode?: string): void {
  syncScope();
  saveActiveState();
  const existing = tabs.get(path);
  if (!existing) {
    tabs.set(path, {
      mode: mode ?? "",
      wrap: false,
      scrollTop: 0,
      scrollLeft: 0,
    });
  } else if (mode !== undefined && mode !== existing.mode) {
    // A hint ("open this at its diff") resets the position but keeps wrap.
    existing.mode = mode;
    existing.scrollTop = 0;
    existing.scrollLeft = 0;
  }
  cancelViewerRequest();
  active = path;
  const host = document.getElementById("file-view");
  const snapshot = snapshots.get(path);
  if (host && snapshot && snapshot.shell.dataset["mode"] === existing?.mode) {
    snapshots.delete(path);
    snapshots.set(path, snapshot);
    host.setAttribute("aria-busy", "true");
    if (viewer() !== snapshot.shell) host.replaceChildren(snapshot.shell);
  } else {
    viewerStatus(path);
  }
  renderTabs();
  setOpen(true);
  restoreViewer();
  // Reopening the same file (e.g. retry or an explicit diff hint) can
  // already have an established watch. Otherwise it owns the first read.
  if (watchReadStarted) loadViewer(path);
}

function emptyViewer(): void {
  const host = document.getElementById("file-view");
  if (!host) return;
  host.removeAttribute("aria-busy");
  const empty = document.createElement("div");
  empty.className = "file-viewer-empty";
  empty.textContent = "No file open";
  host.replaceChildren(empty);
}

function closeTab(path: string): void {
  const wasActive = active === path;
  const paths = [...tabs.keys()];
  const index = paths.indexOf(path);
  snapshots.delete(path);
  tabs.delete(path);
  if (!wasActive) {
    renderTabs();
    return;
  }
  const neighbor = paths[index + 1] ?? paths[index - 1];
  if (neighbor === undefined) {
    active = null;
    renderTabs();
    cancelViewerRequest();
    emptyViewer();
    closePanel();
    return;
  }
  openFile(neighbor);
}

// --- Live watch ----------------------------------------------------------

let stream: EventSource | null = null;
let watchController: AbortController | null = null;
let watching: string | null = null;
let watchConnected = false;
let watchReadStarted = false;

function disconnectWatch(): void {
  watchController?.abort();
  watchController = null;
  stream?.close();
  stream = null;
  watching = null;
  watchConnected = false;
  watchReadStarted = false;
  showWatching(false);
}

/** The dot, and the "live"/"static" word the toolbars carry beside it. */
function showWatching(live: boolean): void {
  const element = viewer();
  if (!element) return;
  const pill = element.querySelector<HTMLElement>(".file-viewer-live");
  if (pill) {
    pill.classList.toggle("is-live", live);
    pill.title = live ? "Live sync active" : "Not watching";
  }
  const word = element.querySelector(".file-viewer-live-label");
  if (word) word.textContent = live ? "live" : "static";
}

function connectWatch(): void {
  if (!isOpen() || active === null) {
    disconnectWatch();
    return;
  }
  if (watching === active && stream !== null) return;
  disconnectWatch();
  watching = active;
  const source = new EventSource(
    `/files/watch?path=${encodeURIComponent(active)}&${scopeQuery()}`,
  );
  stream = source;
  watchController = new AbortController();
  const { signal } = watchController;
  // The server acknowledges only after registering the watcher. One read
  // after that barrier covers both the initial snapshot and a reconnect gap.
  // Don't strand static files if SSE is rejected, buffered or unavailable.
  const fallback = () => {
    if (!watchReadStarted) refresh();
  };
  const timeout = setTimeout(fallback, WATCH_GRACE_MS);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timeout);
    },
    { once: true },
  );
  function refresh() {
    clearTimeout(timeout);
    watchReadStarted = true;
    if (active !== null) {
      saveActiveState();
      loadViewer(active);
    }
  }
  source.addEventListener(
    "connected",
    () => {
      watchConnected = true;
      refresh();
    },
    { signal },
  );
  source.addEventListener(
    "change",
    () => {
      if (watchReadStarted) refresh();
    },
    { signal },
  );
  source.addEventListener(
    "error",
    () => {
      watchConnected = false;
      showWatching(false);
      fallback();
    },
    { signal },
  );
  // The server gave up on this file; reconnecting would only fail again.
  source.addEventListener(
    "watch-error",
    () => {
      fallback();
      disconnectWatch();
    },
    { signal },
  );
}

// --- Line ranges ---------------------------------------------------------

function lineOf(node: Node | null): number | null {
  const element =
    node instanceof Element ? node : (node?.parentElement ?? null);
  const row = element?.closest<HTMLElement>(".file-source-line");
  const value = Number(row?.dataset["lineNumber"]);
  return Number.isInteger(value) ? value : null;
}

/** The lines the reader actually selected, trimmed to what is highlighted. */
function selectedRange(): { start: number; end: number } | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const source = viewer()?.querySelector(".file-source-view");
  if (!source || !source.contains(range.commonAncestorContainer)) return null;
  const first = lineOf(range.startContainer);
  const last = lineOf(range.endContainer);
  if (first === null || last === null) return null;
  // A selection that ends at offset 0 of a row never covered that row.
  const end = range.endOffset === 0 && last > first ? last - 1 : last;
  return { start: Math.min(first, end), end: Math.max(first, end) };
}

function mentionActiveFile(): void {
  const element = viewer();
  const area = textarea();
  if (!element || !area || area.closest("[inert]")) return;
  const relative = element.dataset["relative"] ?? element.dataset["path"] ?? "";
  if (relative === "") return;
  const range = selectedRange();
  const insert = buildAtInsertText(
    { path: relative, isDir: false },
    false,
    range ?? undefined,
  );
  replaceRange(
    area,
    area.selectionStart,
    area.selectionEnd,
    insert.text,
    insert.caret,
  );
}

// --- The explorer tree ---------------------------------------------------

function treeItems(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#file-tree [role='treeitem']"),
  ].filter((item) => item.offsetParent !== null);
}

function focusItem(item: HTMLElement | undefined): void {
  if (!item) return;
  for (const other of treeItems()) other.tabIndex = -1;
  item.tabIndex = 0;
  item.focus();
}

function expand(item: HTMLElement, open: boolean): void {
  if (item.dataset["dir"] !== "1") return;
  item.setAttribute("aria-expanded", open ? "true" : "false");
  const children = item.querySelector<HTMLElement>(":scope > [data-children]");
  if (children) children.hidden = !open;
  // CSS turns the chevron and opens the folder icon.
  if (open) item.dispatchEvent(new CustomEvent("expand"));
}

function activate(item: HTMLElement): void {
  const path = item.dataset["path"] ?? item.dataset["filePath"];
  if (path === undefined) return;
  if (item.dataset["dir"] === "1") {
    expand(item, item.getAttribute("aria-expanded") !== "true");
    return;
  }
  openFile(path, item.dataset["fileMode"]);
}

function onTreeKey(event: KeyboardEvent): void {
  const item = event.target;
  if (
    !(item instanceof HTMLElement) ||
    !item.matches("#file-tree:not([inert]) [role='treeitem']")
  )
    return;
  const items = treeItems();
  const index = items.indexOf(item);
  switch (event.key) {
    case "ArrowDown":
      focusItem(items[index + 1]);
      break;
    case "ArrowUp":
      focusItem(items[index - 1]);
      break;
    case "ArrowRight":
      if (item.dataset["dir"] !== "1") return;
      if (item.getAttribute("aria-expanded") === "true") {
        focusItem(items[index + 1]);
      } else expand(item, true);
      break;
    case "ArrowLeft":
      if (item.getAttribute("aria-expanded") === "true") expand(item, false);
      else {
        focusItem(
          item.parentElement?.closest<HTMLElement>("[role='treeitem']") ??
            undefined,
        );
      }
      break;
    case "Home":
      focusItem(items[0]);
      break;
    case "End":
      focusItem(items.at(-1));
      break;
    case "Enter":
    case " ":
      activate(item);
      break;
    default:
      return;
  }
  event.preventDefault();
}

// --- Changed files -------------------------------------------------------

function changesToggle(): HTMLElement | null {
  return document.getElementById("explorer-changes-toggle");
}

function showingChanges(): boolean {
  return changesToggle()?.getAttribute("aria-pressed") === "true";
}

function explorerUrl(): string {
  const base = `/files/explorer?${scopeQuery()}`;
  return showingChanges() ? `${base}&changes=1` : base;
}

/**
 * The magnifier in the explorer header opens the field and closes it again,
 * as pi-web's `fileSearchOpen` does; closing it puts the tree back.
 */
function toggleFileSearch(button: Element): void {
  const field = document.getElementById("file-search-field");
  const input = document.getElementById("file-search");
  if (!field || !(input instanceof HTMLInputElement)) return;
  const open = field.hidden;
  field.hidden = !open;
  button.setAttribute("aria-pressed", open ? "true" : "false");
  if (open) {
    input.focus();
    return;
  }
  if (input.value !== "") clearSearch(input);
}

function clearSearch(input: HTMLInputElement): void {
  input.value = "";
  // htmx listens for `search`, which is what clearing the field fires.
  input.dispatchEvent(new Event("search", { bubbles: true }));
}

function fileSearch(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>("#file-search");
}

function searchMatches(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      "#file-tree.file-tree-search:not([inert]) [role='treeitem'][data-path]:not([data-dir])",
    ),
  ];
}

function onSearchKey(event: KeyboardEvent): void {
  if (
    event.key !== "Escape" &&
    event.key !== "ArrowDown" &&
    event.key !== "Enter"
  )
    return;
  const input = fileSearch();
  if (!input) return;
  if (
    event.key === "Escape" &&
    (event.target === input ||
      (event.target instanceof Element &&
        event.target.closest("#file-tree.file-tree-search")))
  ) {
    event.preventDefault();
    input.focus();
    clearSearch(input);
    return;
  }
  if (event.target !== input || !input.value.trim()) return;
  event.preventDefault();
  // The expanded directories provide context, not additional hits. Count
  // even collapsed matches for Enter, but only move focus to a visible row.
  const matches = searchMatches();
  if (event.key === "ArrowDown")
    focusItem(matches.find((item) => item.offsetParent !== null));
  else if (matches.length === 1 && matches[0]) activate(matches[0]);
}

/** pi-web only offers the toggle while something is actually changed. */
function syncChangesToggle(): void {
  const toggle = changesToggle();
  const tree = document.getElementById("file-tree");
  if (!toggle || !tree) return;
  // Search results carry no count; they are a view of the same tree, so the
  // button keeps whatever the last explorer fragment said.
  const reported = tree.dataset["changes"];
  if (reported === undefined) return;
  const count = Number(reported);
  toggle.hidden = count === 0;
  const label = plural(count, "changed file");
  toggle.title = label;
  toggle.setAttribute("aria-label", label);
  if (count === 0) toggle.setAttribute("aria-pressed", "false");
}

// --- Resizing ------------------------------------------------------------

function mountPanelResize(handle: HTMLElement, signal: AbortSignal): void {
  handle.inert = !isOpen();
  setUpResize(
    {
      handle,
      storageKey: WIDTH_KEY,
      property: "--right-panel-width",
      min: MIN_WIDTH,
      max: maxWidth,
      fallback: defaultWidth,
      // Anchored to the right edge: the width is the distance to it.
      widthAt: (clientX) => innerWidth - clientX,
    },
    signal,
  );
}

/**
 * What only the browser can measure: an image's pixels and an audio file's
 * length. Both land in the slot the media toolbar keeps for them, ahead of
 * the size the server already rendered.
 */
function describeMedia(root: ParentNode): void {
  const slot = root.querySelector<HTMLElement>(".file-viewer-measured");
  if (!slot) return;
  const image = root.querySelector("img");
  if (image) {
    const size = () => {
      if (image.naturalWidth > 0) {
        slot.textContent = `${String(image.naturalWidth)} × ${String(image.naturalHeight)}`;
      }
    };
    if (image.complete) size();
  }
  const audio = root.querySelector("audio");
  if (audio) {
    const length = () => {
      if (!Number.isFinite(audio.duration)) return;
      const seconds = Math.round(audio.duration);
      const minutes = Math.floor(seconds / 60);
      slot.textContent = `${String(minutes)}:${String(seconds % 60).padStart(2, "0")}`;
    };
    if (audio.readyState > 0) length();
  }
}

export function setUpFiles(): void {
  setUpRegion("#file-panel", (_owner, signal) => {
    tabScope = currentScope();
    clearTabs();
    renderTabs();
    emptyViewer();
    setOpen(false);
    signal.addEventListener("abort", clearTabs, { once: true });
    const narrow = matchMedia("(max-width: 959px)");
    narrow.addEventListener(
      "change",
      () => {
        if (
          narrow.matches &&
          isOpen() &&
          document.activeElement?.matches("#composer-text, .opening-draft")
        )
          setOpen(false);
      },
      { signal },
    );
  });
  setUpRegion("main[data-cwd]", syncScope);
  setUpRegion(".right-panel-resize-handle", mountPanelResize);
  setUpRegion("#file-panel-toggle", () => {
    setOpen(isOpen());
  });
  for (const type of ["load", "loadedmetadata"]) {
    document.addEventListener(
      type,
      (event) => {
        const target = event.target;
        if (
          !(
            target instanceof HTMLImageElement ||
            target instanceof HTMLAudioElement
          )
        )
          return;
        const root = target.closest("#file-view .file-viewer-shell");
        if (root) describeMedia(root);
      },
      true,
    );
  }

  // Mode buttons and watch refreshes share the same viewer request lifecycle.
  document.addEventListener("htmx:config:request", (event) => {
    const ctx = requestContext(event);
    if (!isViewerRequest(ctx)) return;
    const params = new URL(ctx.request.action, document.baseURI).searchParams;
    const path = params.get("path");
    if (
      !ctx.target.isConnected ||
      path === null ||
      path !== active ||
      tabScope !== currentScope()
    ) {
      event.preventDefault();
      return;
    }
    saveActiveState();
    cancelViewerRequest();
    viewerRequest = ctx;
    const state = tabs.get(path);
    const mode = params.get("mode");
    if (state && mode) state.mode = mode;
    const shell = viewer();
    if (
      shell &&
      shell.dataset["path"] === path &&
      shell.dataset["mode"] === state?.mode
    ) {
      ctx.target.setAttribute("aria-busy", "true");
    } else {
      viewerStatus(path);
    }
  });
  for (const type of ["htmx:before:response", "htmx:before:swap"]) {
    document.addEventListener(type, (event) => {
      const ctx = requestContext(event);
      if (isViewerRequest(ctx) && !currentViewerRequest(ctx))
        event.preventDefault();
    });
  }
  for (const type of ["htmx:after:request", "htmx:error"]) {
    document.addEventListener(type, (event) => {
      const ctx = requestContext(event) as HtmxRequestCtx | undefined;
      if (!ctx || !isViewerRequest(ctx)) return;
      if (!currentViewerRequest(ctx) || active === null) {
        event.preventDefault();
        return;
      }
      if (type === "htmx:error" || ctx.response?.status !== 200 || !ctx.text) {
        // Never leave stale text on screen or available to reopen on a
        // refusal, deletion or failed validation.
        event.preventDefault();
        snapshots.delete(active);
        viewerRequest = null;
        viewerStatus(active, true);
        return;
      }
      const snapshot = snapshots.get(active);
      if (
        snapshot &&
        snapshot.shell === viewer() &&
        snapshot.html === ctx.text
      ) {
        // Exact server response match: leave focus, selection and any
        // interactions since activation untouched, without a second parse.
        event.preventDefault();
        viewerRequest = null;
        ctx.target.removeAttribute("aria-busy");
        showWatching(watchConnected && watching === active);
      } else {
        // The reader can keep scrolling while the read is in flight.
        saveActiveState();
      }
    });
  }

  // Anything carrying a path opens the viewer: a transcript link, a
  // written-file chip, a tool call's path, a changes row, a tree row.
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#file-panel-toggle")) {
      setOpen(!isOpen());
      return;
    }
    // Between 641 and 959px the panel overlays the conversation, and the
    // dimmed backdrop over it closes the panel, as pi-web's does.
    if (target.closest("#file-panel-close, .right-panel-overlay-backdrop")) {
      closePanel();
      return;
    }
    const tab = target.closest<HTMLElement>("#file-tabs [data-path]");
    if (tab) {
      const path = tab.dataset["path"] ?? "";
      if (target.closest("[data-close]")) closeTab(path);
      else if (path !== active) openFile(path);
      return;
    }
    if (target.closest("[data-wrap-toggle]")) {
      const state = active === null ? undefined : tabs.get(active);
      if (!state) return;
      state.wrap = !state.wrap;
      applyWrap(state.wrap);
      return;
    }
    if (target.closest("[data-mention-file]")) {
      mentionActiveFile();
      return;
    }
    const search = target.closest("#explorer-search-toggle");
    if (search) {
      toggleFileSearch(search);
      return;
    }
    const toggle = target.closest("#explorer-changes-toggle");
    if (toggle) {
      const showing = showingChanges();
      toggle.setAttribute("aria-pressed", showing ? "false" : "true");
      const input = fileSearch();
      if (input?.value) {
        clearSearch(input);
        return;
      }
      void htmx()?.ajax("GET", explorerUrl(), {
        source: "#file-explorer",
        target: "#file-explorer",
        swap: "innerHTML settle:0ms",
      });
      return;
    }
    const holder = target.closest<HTMLElement>("[data-file-path]");
    if (holder) {
      event.preventDefault();
      // A modal would stay above the panel the file opens in.
      holder.closest<HTMLDialogElement>("dialog[open]")?.close();
      openFile(
        holder.dataset["filePath"] ?? "",
        holder.dataset["fileMode"] ?? undefined,
      );
      return;
    }
    const row = target.closest<HTMLElement>(".file-tree-row");
    const item = row?.parentElement;
    if (item && !target.closest(".file-tree-action")) {
      focusItem(item);
      activate(item);
    }
  });

  // The mention button must not steal the selection it is about to quote.
  document.addEventListener("pointerdown", (event) => {
    if ((event.target as Element | null)?.closest("[data-mention-file]")) {
      event.preventDefault();
    }
  });

  // Middle click closes a tab, as it does in a browser.
  document.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    const tab = (event.target as Element | null)?.closest<HTMLElement>(
      "#file-tabs [data-path]",
    );
    if (!tab) return;
    event.preventDefault();
    closeTab(tab.dataset["path"] ?? "");
  });

  // Capture Escape before the shell's turn shortcut, including when focus
  // has moved from the input to a result.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && overlay() && isOpen() && !somethingOpen()) {
        event.preventDefault();
        // A focused composer underneath the overlay also handles Escape at
        // the form, before the document's defaultPrevented-aware shortcuts.
        if (
          event.target instanceof Element &&
          event.target.closest("#composer")
        )
          event.stopPropagation();
        closePanel();
        return;
      }
      onSearchKey(event);
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    onTabKey(event);
    onTreeKey(event);
  });

  // Invalidate immediately, including the debounce interval. The whole
  // tree is replaced by the winning response; Escape can always clear it.
  for (const type of ["input", "search"]) {
    document.addEventListener(
      type,
      (event) => {
        if (
          event.target instanceof HTMLInputElement &&
          event.target.id === "file-search"
        )
          document.getElementById("file-tree")?.setAttribute("inert", "");
      },
      true,
    );
  }
  document.addEventListener("htmx:before:swap", (event) => {
    const { request, target } = requestContext(event);
    if (target.id !== "file-explorer") return;
    const url = new URL(request.action, document.baseURI);
    const value = fileSearch()?.value ?? "";
    if (request.signal.aborted || (url.searchParams.get("q") ?? "") !== value)
      event.preventDefault();
  });

  // The explorer refreshes itself on every settled turn, and clearing the
  // search puts it back; keep the changed files showing when that is what
  // the reader asked for.
  document.addEventListener("htmx:config:request", (event) => {
    const { request, target } = requestContext(event);
    const url = new URL(request.action, document.baseURI);
    if (url.pathname !== "/files/explorer" && url.pathname !== "/files/search")
      return;
    if (!(request.body instanceof FormData)) return;
    const value = fileSearch()?.value ?? "";
    if (
      target.id === "file-explorer" &&
      url.pathname === "/files/explorer" &&
      value !== ""
    ) {
      // A settled turn or manual refresh must not replace hits with a listing.
      request.action = `/files/search${url.search}`;
      request.body.set("q", value);
    }
    if (showingChanges()) request.body.set("changes", "1");
  });

  // A refreshed tree loses focus positions; the first row becomes the entry.
  document.addEventListener("htmx:after:settle", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === "file-explorer" || target.id === "file-tree") {
      const first = searchMatches()[0] ?? treeItems()[0];
      if (first) first.tabIndex = 0;
      syncChangesToggle();
    }
    if (target.id !== "file-view") return;
    const shell = viewer();
    if (!shell || active === null) return;
    if (viewerRequest?.text && currentViewerRequest(viewerRequest)) {
      remember(active, { shell, html: viewerRequest.text });
      viewerRequest = null;
    }
    target.removeAttribute("aria-busy");
    restoreViewer();
  });

  // A viewer that scrolls records where it is, so switching tabs comes back.
  document.addEventListener(
    "scroll",
    (event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.classList.contains("file-viewer-content")
      ) {
        saveActiveState();
      }
    },
    true,
  );

  addEventListener("pagehide", disconnectWatch);
  addEventListener("pageshow", connectWatch);
}
