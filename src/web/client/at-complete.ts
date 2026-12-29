import {
  type AtQuery,
  buildAtInsertText,
  extractAtQuery,
  type FileEntry,
  type FileSearch,
  fileSearch,
  isFilePathQuery,
} from "@core/composer";
import { baseName, catppuccinIcon } from "@core/file-types";
import { escapeHtml } from "@core/html";
import { catppuccinIconUrl } from "@web/views/icons";
import { type MenuEndpoints, replaceRange } from "./editor.ts";
import { createMenu, handleMenuKey, type Menu } from "./menu.ts";

// `@` completion. Plain names are matched against a cached index of the whole
// folder in the browser, so typing costs nothing; only path-like queries
// (`@./`, `@~/`) and a truncated index need the server.

const INDEX_TTL_MS = 10_000;
const SEARCH_DEBOUNCE_MS = 150;

/** pi-web's Catppuccin mask, built here because the rows are. */
function icon(entry: FileEntry): string {
  const name = entry.isDir ? "_folder" : catppuccinIcon(entry.path);
  return `<span aria-hidden="true" class="catppuccin-file-icon" style="--catppuccin-icon: url(${catppuccinIconUrl(name)})"></span>`;
}

/** One row: the directory prefix dim, the name plain, "/" dim for folders. */
function row(entry: FileEntry, index: number): string {
  const name = baseName(entry.path);
  const prefix = entry.path.slice(0, entry.path.length - name.length);
  const dim = (text: string) =>
    `<span class="composer-file-prefix">${escapeHtml(text)}</span>`;
  return (
    `<button type="button" class="menu-item composer-file-option"` +
    ` data-index="${String(index)}" data-path="${escapeHtml(entry.path)}" data-dir="${entry.isDir ? "1" : ""}">` +
    `${icon(entry)}<span class="composer-file-name">` +
    `${prefix === "" ? "" : dim(prefix)}${escapeHtml(name)}${entry.isDir ? dim("/") : ""}` +
    `</span></button>`
  );
}

/** pi-web's `@` panel: the count header, then the matches. */
function panel(title: string, body: string): string {
  return (
    `<div class="composer-menu-header"><span>${escapeHtml(title)}</span>` +
    `<span class="composer-menu-hint">Tab / Enter</span></div>` +
    `<div class="composer-file-list">${body}</div>`
  );
}

function note(text: string): string {
  return `<div class="composer-file-note">${escapeHtml(text)}</div>`;
}

function renderEntries(entries: FileEntry[], hint = ""): string {
  const label =
    entries.length === 1 ? "1 match" : `${String(entries.length)} matches`;
  return panel(
    `Files · ${label}${hint}`,
    entries.length === 0
      ? note("No matching files")
      : entries.map((entry, index) => row(entry, index)).join(""),
  );
}

export type AtMenu = {
  refresh(): void;
  close(): void;
  handleKey(event: KeyboardEvent, completeOnEnter: boolean): boolean;
};

export function setUpAtCompletion(
  endpoints: MenuEndpoints | null,
  owner: ParentNode = document,
  signal?: AbortSignal,
): AtMenu {
  const textarea = () =>
    owner.querySelector<HTMLTextAreaElement>("#composer-text");
  let token: AtQuery | null = null;
  let index: {
    search: FileSearch;
    truncated: boolean;
    loadedAt: number;
  } | null = null;
  let indexLoad: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let search: AbortController | undefined;
  const indexController = new AbortController();
  signal?.addEventListener(
    "abort",
    () => {
      close();
      indexController.abort();
    },
    { once: true },
  );

  const menu: Menu = createMenu(
    "at-menu",
    (item) => {
      const area = textarea();
      const path = item.dataset["path"];
      if (!area || !token || path === undefined) return;
      // Moving the caret does not fire input. Never replace a different
      // token, even if it happens to have the same query.
      const caret = area.selectionStart;
      const current = extractAtQuery(area.value.slice(0, caret));
      if (
        current?.start !== token.start ||
        current.quoted !== token.quoted ||
        current.query !== token.query
      ) {
        close();
        return;
      }
      const insert = buildAtInsertText(
        { path, isDir: item.dataset["dir"] === "1" },
        token.quoted,
      );
      // Completing inside a quoted token swallows the closing quote.
      const end = token.quoted && area.value[caret] === '"' ? caret + 1 : caret;
      replaceRange(area, token.start, end, insert.text, insert.caret);
      if (item.dataset["dir"] === "1") refresh();
      else menu.close();
    },
    owner,
    signal,
  );

  function showLocal(query: string, searching = false): void {
    if (!index) {
      menu.close();
      return;
    }
    // A truncated index answers from what it has while the server searches
    // the rest, and pi-web says so in the header.
    const hint = searching
      ? " · searching all files…"
      : index.truncated
        ? " · index truncated"
        : "";
    const html = renderEntries(index.search(query), hint);
    if (searching) menu.loading(html);
    else menu.render(html);
  }

  /**
   * Every keystroke waits for the same request, so the menu opens as soon as
   * the list arrives however fast the reader types.
   */
  function loadIndex(): Promise<void> {
    if (!indexLoad) {
      const load = fetchIndex();
      indexLoad = load;
      void load.then(() => {
        indexLoad = undefined;
      });
    }
    return indexLoad;
  }

  async function fetchIndex(): Promise<void> {
    if (signal?.aborted || endpoints === null) return;
    try {
      const response = await fetch(endpoints.index(""), {
        signal: indexController.signal,
      });
      if (!response.ok) return;
      const body = (await response.json()) as {
        files?: string[];
        truncated?: boolean;
      };
      // Prepared once per load: a keystroke only runs the query.
      index = {
        search: fileSearch(body.files ?? []),
        truncated: body.truncated ?? false,
        loadedAt: Date.now(),
      };
    } catch {
      // Keep whatever index we had; without one, the next keystroke asks again.
    }
  }

  async function serverSearch(query: string, path: boolean): Promise<void> {
    if (signal?.aborted || endpoints === null) return;
    search?.abort();
    const controller = new AbortController();
    search = controller;
    const url = path ? endpoints.completion(query) : endpoints.index(query);
    try {
      const response = await fetch(url, { signal: controller.signal });
      const body = (await response.json()) as { matches?: FileEntry[] };
      if (controller.signal.aborted) return;
      if (signal?.aborted || token?.query !== query) return;
      if (!response.ok) {
        menu.render(panel("Files", note("Cannot list this directory")));
        return;
      }
      menu.render(renderEntries(body.matches ?? []));
    } catch {
      if (signal?.aborted || controller.signal.aborted) return;
      if (path) menu.render(panel("Files", note("Cannot list this directory")));
      else showLocal(query);
    }
  }

  function refresh(): void {
    if (signal?.aborted) return;
    clearTimeout(timer);
    search?.abort();
    const area = textarea();
    if (!area) return;
    token = extractAtQuery(area.value.slice(0, area.selectionStart));
    if (!token || endpoints === null) {
      menu.close();
      return;
    }
    const request = token;
    const { query } = request;
    if (isFilePathQuery(query)) {
      menu.loading(panel("Loading files...", ""));
      timer = setTimeout(
        () => void serverSearch(query, true),
        SEARCH_DEBOUNCE_MS,
      );
      return;
    }
    const filter = () => {
      if (signal?.aborted || token !== request) return;
      const searching = index?.truncated && query !== "";
      showLocal(query, searching);
      if (searching) {
        timer = setTimeout(
          () => void serverSearch(query, false),
          SEARCH_DEBOUNCE_MS,
        );
      }
    };
    if (index && Date.now() - index.loadedAt < INDEX_TTL_MS) filter();
    else {
      menu.loading(panel("Loading files...", ""));
      void loadIndex().then(filter);
    }
  }

  function close(): void {
    clearTimeout(timer);
    search?.abort();
    // The shared index may finish and remain reusable, but must not reopen
    // a dismissed query. The next input supplies a new token.
    token = null;
    menu.close();
  }

  return {
    refresh,
    close,
    handleKey(event, completeOnEnter) {
      return handleMenuKey(menu, event, completeOnEnter, close);
    },
  };
}
