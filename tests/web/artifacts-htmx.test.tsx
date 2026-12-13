import type { AssistantItem, TranscriptItem } from "@core/transcript";
import { type ItemActions, Items, TurnFragment } from "@web/views/Items";
import { build } from "esbuild";
import type { HTMLElement, HTMLIFrameElement } from "happy-dom";
import { expect, it } from "vitest";
import { streamingFixture } from "#/web/fixtures/streaming";
import { required } from "#/web/helpers";
import { htmxBrowser, page } from "#/web/htmx4-browser";

// Shipped HTMX and the real client around a visualization that is running:
// the frame is the reader's from then on, and no update may rebuild it. The
// document runtime is replaced by one that records what it was asked for.

const client = (
  await build({
    stdin: {
      contents: `import './src/web/client/main.ts';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    plugins: [
      {
        name: "recording-artifact-runtime",
        setup(bundle) {
          bundle.onResolve({ filter: /\/artifact-document(\.ts)?$/ }, () => ({
            path: "artifact-document",
            namespace: "recording-runtime",
          }));
          bundle.onLoad(
            { filter: /.*/, namespace: "recording-runtime" },
            () => ({
              contents: `export function artifactDocument(source) {
              (globalThis.documentsBuilt ??= []).push(source);
              return Promise.resolve("<!doctype html><p>built</p>");
            }`,
            }),
          );
        },
      },
    ],
  })
).outputFiles
  .map((file) => file.text)
  .join("\n");

const actions: ItemActions = {
  sessionId: "s1",
  cwd: "/repo",
  starred: new Set(),
};
const markup = (node: unknown) => String(node);
const timestamp = "2026-01-05T13:09:00.000Z";
const fence = (body: string) => `\`\`\`html-ui\n${body}\n\`\`\``;
/** Markup HTMX would act on, were any of it ever more than text in a frame. */
const HOSTILE =
  "<script>window.ran = 1</script><title>ran</title>" +
  '<hx-partial hx-target="#messages" hx-swap="innerHTML">replaced</hx-partial>' +
  '<div hx-swap-oob="innerHTML:#toasts">replaced</div><button hx-get="/ran" hx-trigger="load">x</button>';
function turn(index: number, text: string, partial = false): TranscriptItem[] {
  const answer: AssistantItem = {
    kind: "assistant",
    entryId: partial ? "partial" : `a${String(index)}`,
    model: "fake-model",
    provider: "fake",
    blocks: [{ kind: "text", text }],
    stopReason: "stop",
    timestamp,
  };
  return [
    {
      kind: "user",
      entryId: `u${String(index)}`,
      text: "draw",
      images: [],
      timestamp,
    },
    answer,
  ];
}
const settled = (items: TranscriptItem[]) =>
  markup(<Items items={items} actions={actions} />);

async function open(messages: string) {
  const browser = await htmxBrowser(
    page(
      `<main data-session-id="s1"><div id="log"><div><div id="messages">${messages}</div><div id="turn"></div></div></div><button id="jump-to-latest" hidden></button><div id="toasts"></div></main>`,
    ),
    () => new Response(""),
    {
      client,
      afterMarkup(window) {
        // happy-dom has no layout: every observed host counts as on screen.
        window.eval(`window.IntersectionObserver = class {
          constructor(callback) { this.callback = callback; }
          observe(target) {
            queueMicrotask(() => this.callback([{ isIntersecting: true, target }], this));
          }
          unobserve() {}
        };`);
      },
    },
  );
  const { window, document } = browser;
  const swap = (text: string) =>
    window.eval(`htmx.swap({
      sourceElement: document.body, target: document.body, swap: 'none',
      text: ${JSON.stringify(text)}
    })`) as Promise<void>;
  const frame = async (id: string) => {
    await expect
      .poll(() => document.querySelector(`#${id} iframe`))
      .not.toBeNull();
    return required(
      document.querySelector(`#${id} iframe`),
    ) as unknown as HTMLIFrameElement;
  };
  const built = () =>
    (window as unknown as { documentsBuilt?: string[] }).documentsBuilt ?? [];
  return { ...browser, swap, frame, built };
}

it("keeps a running frame and the reader's toggles through a morph of the log", async () => {
  const first = turn(1, `Chart:\n\n${fence("<b>one</b>")}\n\nDone.`);
  const { document, swap, frame, built } = await open(settled(first));
  const running = await frame("artifact-a1-0-0");
  const host = required(document.getElementById("artifact-a1-0-0"));
  required(
    host.querySelector<HTMLElement>('[data-artifact-action="source"]'),
  ).click();
  expect(host.querySelector("pre")?.hidden).toBe(false);

  // A saved-session check or a stream handoff sends the whole window again.
  const second = turn(2, fence("<b>two</b>"));
  await swap(
    `<hx-partial hx-target="#messages" hx-swap="innerMorph">${settled([...first, ...second])}</hx-partial>`,
  );
  const added = await frame("artifact-a2-0-0");
  expect(document.getElementById("artifact-a1-0-0")).toBe(host);
  expect(host.querySelector("iframe")).toBe(running);
  expect(host.getAttribute("data-artifact")).toBe("running");
  expect(host.querySelector("pre")?.hidden).toBe(false);
  expect(
    host
      .querySelector('[data-artifact-action="source"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("true");
  expect(added).not.toBe(running);
  expect(built()).toEqual(["<b>one</b>", "<b>two</b>"]);

  // The same window once more changes nothing at all.
  await swap(
    `<hx-partial hx-target="#messages" hx-swap="innerMorph">${settled([...first, ...second])}</hx-partial>`,
  );
  expect(host.querySelector("iframe")).toBe(running);
  expect(document.querySelector("#artifact-a2-0-0 iframe")).toBe(added);
  expect(document.querySelectorAll("iframe")).toHaveLength(2);
  expect(built()).toHaveLength(2);
});

it("builds a streamed visualization once, after its turn settles, beside the earlier ones", async () => {
  const first = turn(1, fence("<b>one</b>"));
  const { document, window, requests, swap, frame, built } = await open(
    settled(first),
  );
  const running = await frame("artifact-a1-0-0");
  const status = {
    ...(await streamingFixture()).snapshot.status,
    running: true,
  };
  const live = (text: string) =>
    `<hx-partial hx-target="#turn" hx-swap="innerMorph">${markup(
      <TurnFragment
        items={turn(2, text, true)}
        actions={actions}
        status={status}
      />,
    )}</hx-partial>`;

  // The fence opens, fills, closes, and prose follows: never more than a
  // placeholder, and never a second document.
  for (const text of [
    `Drawing\n\n\`\`\`html-ui\n${HOSTILE.slice(0, 20)}`,
    `Drawing\n\n\`\`\`html-ui\n${HOSTILE}`,
    `Drawing\n\n${fence(HOSTILE)}`,
    `Drawing\n\n${fence(HOSTILE)}\n\nand more prose`,
  ]) {
    await swap(live(text));
    expect(document.querySelectorAll("#turn .artifact-pending")).toHaveLength(
      1,
    );
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  }
  expect(document.querySelector("#turn")?.textContent).toContain(
    "and more prose",
  );
  expect(built()).toEqual(["<b>one</b>"]);

  const second = turn(2, `Drawing\n\n${fence(HOSTILE)}\n\nand more prose`);
  await swap(
    `<hx-partial hx-target="#messages" hx-swap="beforeend">${settled(second)}</hx-partial>` +
      '<hx-partial hx-target="#turn" hx-swap="innerMorph"></hx-partial>',
  );
  await frame("artifact-a2-0-0");
  expect(document.querySelector(".artifact-pending")).toBeNull();
  expect(document.querySelector("#artifact-a1-0-0 iframe")).toBe(running);
  expect(built()).toEqual(["<b>one</b>", HOSTILE]);
  // Neither the page nor HTMX parsed any of it: it is text, then a frame.
  expect(document.querySelector("#log script, #log [hx-get]")).toBeNull();
  expect((window as unknown as { ran?: number }).ran).toBeUndefined();
  expect(document.title).not.toBe("ran");
  expect(document.querySelector("#toasts")?.textContent).toBe("");
  expect(document.querySelectorAll("#messages .turn")).toHaveLength(2);
  expect(
    requests.map((request) => new URL(request.url).pathname),
  ).not.toContain("/ran");

  // Later frames of the next turn leave both running frames where they are.
  const added = document.querySelector("#artifact-a2-0-0 iframe");
  await swap(live("Next answer"));
  await swap(
    '<hx-partial hx-target="#turn" hx-swap="innerMorph"></hx-partial>',
  );
  expect(document.querySelector("#artifact-a1-0-0 iframe")).toBe(running);
  expect(document.querySelector("#artifact-a2-0-0 iframe")).toBe(added);
  expect(built()).toHaveLength(2);
});
