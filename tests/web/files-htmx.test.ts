import { html } from "@web/routes/shared";
import { FilePanelBody, Viewer } from "@web/views/Files";
import { requestFinished, required } from "#/web/helpers";
import { htmxBrowser, page } from "#/web/htmx4-browser";
import type { HTMLElement } from "happy-dom";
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
