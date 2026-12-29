import { slashQuery } from "@core/composer";
import { type MenuEndpoints, replaceRange } from "./editor.ts";
import { createMenu, handleMenuKey, type Menu } from "./menu.ts";

// Typing `/` opens the command menu. The list and its ranking are rendered by
// the server; the browser owns only which key does what.

const DEBOUNCE_MS = 80;

export type SlashMenu = {
  refresh(): void;
  close(): void;
  handleKey(event: KeyboardEvent, completeOnEnter: boolean): boolean;
};

export function setUpSlashMenu(
  endpoints: MenuEndpoints | null,
  owner: ParentNode = document,
  signal?: AbortSignal,
): SlashMenu {
  const textarea = () =>
    owner.querySelector<HTMLTextAreaElement>("#composer-text");
  let renderedQuery: string | undefined;
  const menu: Menu = createMenu(
    "slash-menu",
    (item) => {
      const area = textarea();
      const name = item.dataset["command"];
      if (!area || name === undefined) return;
      if (slashQuery(area.value) !== renderedQuery) {
        menu.close();
        return;
      }
      replaceRange(area, 0, area.value.length, `/${name} `, name.length + 2);
      menu.close();
    },
    owner,
    signal,
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: AbortController | undefined;

  function close(): void {
    clearTimeout(timer);
    inFlight?.abort();
    menu.close();
  }

  signal?.addEventListener("abort", close, { once: true });

  const load = (query: string): void => {
    if (signal?.aborted || endpoints === null) return;
    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    fetch(endpoints.commands(query), {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.text() : ""))
      .then((html) => {
        if (signal?.aborted || controller.signal.aborted) return;
        if (html.trim() === "" || slashQuery(textarea()?.value ?? "") !== query)
          menu.close();
        else {
          renderedQuery = query;
          menu.render(html);
        }
      })
      .catch(() => {
        // A lookup a newer one replaced leaves the menu to that one.
        if (!signal?.aborted && !controller.signal.aborted) menu.close();
      });
  };

  return {
    refresh() {
      if (signal?.aborted) return;
      clearTimeout(timer);
      inFlight?.abort();
      const area = textarea();
      const query = slashQuery(area?.value ?? "");
      if (query === null || endpoints === null) {
        menu.close();
        return;
      }
      menu.loading('<div class="composer-menu-header">Loading commands…</div>');
      timer = setTimeout(() => {
        load(query);
      }, DEBOUNCE_MS);
    },
    close,
    handleKey(event, completeOnEnter) {
      return handleMenuKey(menu, event, completeOnEnter, close);
    },
  };
}
