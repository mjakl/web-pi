import { html } from "@web/routes/shared";
import {
  ExplorerSection,
  FilePanelBody,
  SearchResults,
  Viewer,
} from "@web/views/Files";
import { requestFinished, required } from "#/web/helpers";
import { htmxBrowser, page } from "#/web/htmx4-browser";
import type { HTMLElement, HTMLInputElement } from "happy-dom";
import { expect, it } from "vitest";

it("issues the latest rapid open and keeps a restored tab's HTMX controls working during revalidation", async () => {
  const paths = ["a", "b", "c"];
  const controls = paths
    .map(
      (name) =>
        `<button id="${name}" data-file-path="/repo/${name}.md"></button>`,
    )
    .join("");
  const pending: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
  const b = await htmxBrowser(
    page(
      `<main data-session-id="s1" data-cwd="/repo">${controls}</main><div id="file-panel"><div id="file-tabs"></div>${await html(FilePanelBody())}</div>`,
    ),
    () => {
      const request = Promise.withResolvers<Response>();
      pending.push(request);
      return request.promise;
    },
    {
      afterMarkup(window) {
        window.eval(`window.EventSource = class extends EventTarget {
      constructor() {super(); window.watch = this;}
      close() {}
    }`);
      },
    },
  );
  function click(selector: string) {
    required(b.document.querySelector<HTMLElement>(selector)).click();
  }
  function open(selector: string) {
    click(selector);
    b.window.eval("watch.dispatchEvent(new Event('connected'))");
  }
  async function answer(name: string, mode: "preview" | "source" = "preview") {
    const done = requestFinished(b.document, "/files/view");
    const fragment = await html(
      Viewer({
        view: {
          path: `/repo/${name}.md`,
          cwd: "/repo",
          kind: "text",
          language: "markdown",
          text: `# ${name}`,
          size: 3,
        },
        sessionId: "s1",
        mode,
      }),
    );
    required(pending.at(-1)).resolve(new Response(fragment));
    await done;
  }
  for (const name of paths) open(`#${name}`);
  expect(pending).toHaveLength(3);
  expect(b.requests.map((r) => r.signal.aborted)).toEqual([true, true, false]);
  await answer("c");
  const shell = required(b.document.querySelector(".file-viewer-shell"));
  open("#a");
  await answer("a");
  open('.file-tab[data-path="/repo/c.md"]');
  expect(b.document.querySelector(".file-viewer-shell")).toBe(shell);
  click('.file-viewer-mode-button[hx-get*="mode=source"]');
  expect(pending).toHaveLength(6);
  expect(b.requests.at(-2)?.signal.aborted).toBe(true);
  expect(b.requests.at(-1)?.url).toContain("mode=source");
  await answer("c", "source");
  expect(b.document.querySelector(".file-source-view")?.textContent).toContain(
    "# c",
  );
});

it("excludes previous results through debounce, rejects late swaps and lets Escape repeat the same query", async () => {
  const context = { cwd: "/repo", sessionId: "s1", changes: new Map() };
  const pending: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
  const b = await htmxBrowser(
    page(await html(ExplorerSection(context))),
    () => {
      const request = Promise.withResolvers<Response>();
      pending.push(request);
      return request.promise;
    },
    { clock: true },
  );
  const field = required(
    b.document.querySelector<HTMLInputElement>("#file-search"),
  );
  const type = (value: string) => {
    field.value = value;
    field.dispatchEvent(new b.window.Event("input", { bubbles: true }));
  };
  const key = (key: string) => {
    required(b.document.activeElement).dispatchEvent(
      new b.window.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  async function answer(matches: string[]) {
    const done = requestFinished(b.document, "/files/search");
    required(pending.at(-1)).resolve(
      new Response(await html(SearchResults({ context, matches }))),
    );
    await done;
  }
  required(
    b.document.querySelector<HTMLElement>("#explorer-search-toggle"),
  ).click();
  type("release");
  await b.advanceTime(160);
  expect(b.requests.at(-1)?.url).toContain("q=release");
  await answer(["src/release.ts"]);
  const row = required(b.document.querySelector('[data-name="release.ts"]'));
  type("build");
  key("ArrowDown");
  key("Enter");
  expect(b.document.activeElement).toBe(field);
  expect(b.document.querySelector("#file-tree")?.hasAttribute("inert")).toBe(
    true,
  );
  await b.advanceTime(160);
  type("release");
  await answer(["src/build.ts"]);
  expect(b.document.querySelector('[data-name="release.ts"]')).toBe(row);
  await b.advanceTime(160);
  await answer(["src/release.ts"]);
  key("ArrowDown");
  expect(b.document.activeElement?.getAttribute("data-path")).toBe(
    "/repo/src/release.ts",
  );
  key("Escape");
  expect(b.document.activeElement).toBe(field);
  expect(field.value).toBe("");
  expect(new URL(required(b.requests.at(-1)).url).searchParams.get("q")).toBe(
    "",
  );
  type("release");
  await b.advanceTime(160);
  expect(b.requests.at(-2)?.signal.aborted).toBe(true);
  expect(b.requests.at(-1)?.url).toContain("q=release");
});
