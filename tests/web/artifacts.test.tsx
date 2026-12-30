import { assistantEntry, createFakeWorld } from "@adapters/fake/index";
import type { AssistantItem, TranscriptItem } from "@core/transcript";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import { type HtmlUiFence, renderMarkdown } from "@web/markdown";
import { Item, type ItemActions, Items, TurnFragment } from "@web/views/Items";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { open, rawFrames, streamingFixture } from "#/web/fixtures/streaming";
import { parseHtml, required } from "#/web/helpers";

// `html-ui` fences: which ones become a visualization host, and that nothing
// an answer wrote is ever markup in the page itself.

const markup = (node: unknown) => String(node);
const timestamp = "2026-01-05T13:09:00.000Z";
const HOSTILE = `<script>document.title = "ran"</script><img src=x onerror="alert(1)">`;
const fence = (body = HOSTILE, language = "html-ui") =>
  `\`\`\`${language}\n${body}\n\`\`\``;

function fences(source: string): HtmlUiFence[] {
  const seen: HtmlUiFence[] = [];
  renderMarkdown(source, {
    htmlUi(found) {
      seen.push(found);
      return undefined;
    },
  });
  return seen;
}

describe("html-ui fences in Markdown", () => {
  it("stays an ordinary escaped code block unless a renderer is given", () => {
    const html = renderMarkdown(fence());
    expect(html).toContain('<span class="markdown-code-lang">html-ui</span>');
    expect(html).toContain("data-copy-code>Copy</button>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("data-artifact");
  });

  it("numbers complete top-level fences, whatever their fence characters", () => {
    expect(
      fences(
        `Intro\n\n${fence("<b>one</b>")}\n\ntext\n\n~~~~html-ui\n<i>two</i>\n~~~~\n\n   \`\`\`html-ui title\n<u>three</u>\n   \`\`\`\n`,
      ),
    ).toEqual([
      { source: "<b>one</b>", index: 0, closed: true },
      { source: "<i>two</i>", index: 1, closed: true },
      { source: "<u>three</u>", index: 2, closed: true },
    ]);
  });

  it.each([
    ["no closing fence", "```html-ui\n<b>x</b>"],
    ["a trailing newline only", "```html-ui\n<b>x</b>\n"],
    ["a shorter closing fence", "````html-ui\n<b>x</b>\n```"],
    ["the other fence character", "```html-ui\n<b>x</b>\n~~~"],
    ["mixed backticks and tilde", "```html-ui\n<b>x</b>\n```~"],
    ["mixed tildes and backtick", "~~~html-ui\n<b>x</b>\n~~~`\n"],
    ["text on the marker line", "```html-ui\n<b>x</b>\n``` after"],
    ["a closing fence still being typed", "```html-ui\n<b>x</b>\n``"],
    ["only the opening line", "```html-ui"],
  ])("reports %s as unclosed", (_name, source) => {
    expect(fences(source)).toMatchObject([{ index: 0, closed: false }]);
  });

  it.each([
    ["an html fence", fence("<b>x</b>", "html")],
    [
      "another language that starts alike",
      fence("<b>x</b>", "html-ui-example"),
    ],
    ["a quoted example", `> ${fence("<b>x</b>").replaceAll("\n", "\n> ")}`],
    ["an example in a list", `- ${fence("<b>x</b>").replaceAll("\n", "\n  ")}`],
    [
      "a longer fence around one",
      `\`\`\`\`markdown\n${fence("<b>x</b>")}\n\`\`\`\``,
    ],
    ["indented code", "    ```html-ui\n    <b>x</b>\n    ```"],
    ["raw HTML", `<div class="html-ui">${HOSTILE}</div>`],
    ["inline code", "`html-ui` and `<b>x</b>`"],
  ])("never offers %s to the renderer", (_name, source) => {
    expect(fences(source)).toEqual([]);
    const html = renderMarkdown(source, { htmlUi: () => "<mark>drawn</mark>" });
    expect(html).not.toContain("<mark>drawn</mark>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
  });

  it("keeps the code block when the renderer declines", () => {
    const declined = renderMarkdown(fence(), { htmlUi: () => undefined });
    expect(declined).toContain("data-copy-code>Copy</button>");
    expect(declined).toContain("&lt;script&gt;");
  });

  it("is a code block in a Markdown file's preview", async () => {
    const project = await mkdtemp(join(tmpdir(), "web-pi-artifacts-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    await writeFile(join(project, "answer.md"), `# Saved\n\n${fence()}\n`);
    const app = createWebApp({
      workspace: createWorkspace(
        createFakeWorld({
          sessions: [
            {
              summary: {
                id: "s1",
                cwd: project,
                fileSize: 100,
                createdAt: timestamp,
                modifiedAt: timestamp,
              },
              entries: [],
            },
          ],
        }),
      ),
      staticRoot: "/nonexistent",
      defaultCwd: project,
    });
    const response = await app.request(
      `/files/view?${new URLSearchParams({ session: "s1", path: join(project, "answer.md") }).toString()}`,
    );
    expect(response.status).toBe(200);
    const preview = parseHtml(await response.text());
    expect(preview.querySelector(".markdown-code-lang")?.textContent).toBe(
      "html-ui",
    );
    expect(
      preview.querySelector("[data-artifact], .artifact-pending, script"),
    ).toBeNull();
  });
});

const actions: ItemActions = {
  sessionId: "s1",
  cwd: "/repo",
  starred: new Set(),
};
function answer(
  text: string,
  change: Partial<AssistantItem> = {},
): AssistantItem {
  return {
    kind: "assistant",
    entryId: "a1",
    model: "fake-model",
    provider: "fake",
    blocks: [{ kind: "text", text }],
    stopReason: "stop",
    timestamp,
    ...change,
  };
}
const page = (item: TranscriptItem, as: ItemActions = actions) =>
  parseHtml(markup(<Item item={item} actions={as} />));

describe("visualizations in the transcript", () => {
  it("draws a settled answer's fence as an idle host around its escaped source", () => {
    const document = page(answer(`Before\n\n${fence()}\n\nAfter`));
    const host = required(document.querySelector("[data-artifact]"));
    expect(host.id).toBe("artifact-a1-0-0");
    expect(host.getAttribute("data-artifact")).toBe("");
    expect(host.hasAttribute("hx-morph-skip")).toBe(false);
    // The source is text in the code block and nowhere else.
    expect(host.querySelector("code")?.textContent).toBe(HOSTILE);
    expect(host.querySelector("pre")?.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector("script, iframe, img")).toBeNull();
    expect(host.innerHTML).not.toContain("<script>");
    expect(
      host.querySelector(".artifact-window")?.hasAttribute("popover"),
    ).toBe(false);
    expect(host.querySelector(".artifact-status")?.textContent).toBe(
      "Loading visualization…",
    );
    // Every action has a name, and only copying works before a frame runs.
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Restart visualization",
      "Show source",
      "Expand visualization",
      "Download as a standalone HTML file",
      "Copy source",
    ]);
    expect(
      buttons
        .filter((button) => !button.hasAttribute("hidden"))
        .map((button) => button.hasAttribute("data-copy-code")),
    ).toEqual([true]);
    expect(document.body.textContent).toContain("Before");
    expect(document.body.textContent).toContain("After");
  });

  it.each([
    ["```", "```\t"],
    ["````", "   ````` \t "],
    ["~~~", "~~~~\t"],
  ])("closes %s with %s and keeps subsequent prose outside", (open, close) => {
    const source = `${open}html-ui\n${HOSTILE}\n${close}`;
    for (const suffix of ["", "\n", "\nAfter", "\n\nAfter"]) {
      const document = page(answer(source + suffix));
      const host = required(document.querySelector("[data-artifact]"));
      expect(host.querySelector("code")?.textContent).toBe(HOSTILE);
      if (suffix.includes("After"))
        expect(host.nextElementSibling?.textContent).toBe("After");
    }
  });

  it("gives every fence of every block and half its own id", () => {
    const item = answer("", {
      blocks: [
        { kind: "text", text: `${fence("<b>1</b>")}\n\n${fence("<b>2</b>")}` },
        { kind: "thinking", index: 0, text: "hm", deferred: false },
        { kind: "text", text: fence("<b>3</b>") },
      ],
    });
    const ids = (document: ReturnType<typeof page>) =>
      [...document.querySelectorAll("[data-artifact]")].map((host) => host.id);
    expect(ids(page(item))).toEqual([
      "artifact-a1-0-0",
      "artifact-a1-0-1",
      "artifact-a1-2-0",
    ]);
    expect(ids(page({ ...item, fragment: "process" }))).toEqual([
      "artifact-a1-process-0-0",
      "artifact-a1-process-0-1",
      "artifact-a1-process-2-0",
    ]);
  });

  it.each([
    ["a fence the answer never closed", answer("```html-ui\n<b>cut off</b>")],
    ["an empty fence", answer("```html-ui\n\n```")],
    ["a stopped answer", answer(fence(), { stopReason: "aborted" })],
    ["a truncated answer", answer(fence(), { stopReason: "length" })],
    ["a pending saved message", answer(fence(), { stopReason: "pending" })],
    ["a deferred message", answer(fence(), { stopReason: "deferred" })],
    ["a failed answer", answer(fence(), { stopReason: "error" })],
    [
      "an answer with an error message",
      answer(fence(), { errorMessage: "overloaded" }),
    ],
  ])("keeps %s as a code block with its Copy button", (_name, item) => {
    const document = page(item);
    expect(
      document.querySelector("[data-artifact], .artifact-pending, iframe"),
    ).toBeNull();
    const block = required(document.querySelector(".markdown-code-block"));
    expect(block.querySelector(".markdown-code-lang")?.textContent).toBe(
      "html-ui",
    );
    expect(block.querySelector("[data-copy-code]")?.textContent).toBe("Copy");
    expect(document.querySelector("script")).toBeNull();
  });

  it("shows only a placeholder while the answer can still change", () => {
    const partial = answer(`Working\n\n${fence()}\n\nmore prose`, {
      entryId: "partial",
    });
    const unclosed = answer("Working\n\n```html-ui\n<script>half a scr", {
      entryId: "partial",
    });
    const live: ItemActions = { ...actions, live: true, streaming: true };
    for (const document of [
      page(partial, live),
      page(unclosed, live),
      // A finished message of a turn that is still running moves into the
      // log when the turn ends; a frame started now would be started twice.
      page(answer(fence()), live),
    ]) {
      expect(document.querySelector(".artifact-pending")?.textContent).toBe(
        "Creating visualization…",
      );
      expect(
        document.querySelector("[data-artifact], iframe, script, img, pre"),
      ).toBeNull();
    }
    expect(page(partial, live).body.textContent).toContain("more prose");
  });

  it.each<[string, TranscriptItem]>([
    [
      "a request",
      { kind: "user", entryId: "u1", text: fence(), images: [], timestamp },
    ],
    [
      "reasoning",
      answer("", {
        blocks: [
          { kind: "thinking", index: 0, text: fence(), deferred: false },
        ],
      }),
    ],
    [
      "a tool's arguments and output",
      answer("", {
        blocks: [
          {
            kind: "tool",
            call: {
              id: "call-1",
              name: "write",
              arguments: { content: fence() },
              preview: fence(),
              partialArguments: fence(),
            },
          },
        ],
      }),
    ],
    [
      "a compaction summary",
      {
        kind: "compaction",
        entryId: "c1",
        summary: fence(),
        readFiles: [],
        modifiedFiles: [],
        tokensBefore: 10,
        timestamp,
      },
    ],
    [
      "a branch summary",
      { kind: "branch_summary", entryId: "b1", summary: fence(), timestamp },
    ],
    [
      "an injected extension message",
      {
        kind: "note",
        entryId: "n1",
        customType: "extension",
        text: fence(),
        preview: fence(),
        images: [],
        details: fence(),
        timestamp,
      },
    ],
    [
      "shell output",
      {
        kind: "bash",
        entryId: "s1",
        command: "cat answer.md",
        output: fence(),
        exitCode: 0,
        cancelled: false,
        truncated: false,
        excluded: false,
        pending: false,
        timestamp,
      },
    ],
  ])("never draws one from %s", (_name, item) => {
    for (const as of [actions, { ...actions, live: true, streaming: true }]) {
      const document = page(item, as);
      expect(
        document.querySelector(
          "[data-artifact], .artifact-pending, iframe, script, img[onerror]",
        ),
      ).toBeNull();
    }
  });

  it("groups a settled turn's process text like its answer, and a running turn not at all", () => {
    const items: TranscriptItem[] = [
      { kind: "user", entryId: "u1", text: "draw", images: [], timestamp },
      answer(fence("<b>early</b>"), {
        entryId: "a1",
        stopReason: "toolUse",
        blocks: [
          { kind: "text", text: fence("<b>early</b>") },
          {
            kind: "tool",
            call: {
              id: "call-1",
              name: "read",
              arguments: {},
              preview: "",
              result: {
                entryId: "r1",
                text: fence(),
                isError: false,
                images: [],
              },
            },
          },
        ],
      }),
      answer(fence("<b>final</b>"), { entryId: "a2" }),
    ];
    const settled = parseHtml(
      markup(<Items items={items} actions={actions} />),
    );
    expect(
      [...settled.querySelectorAll("[data-artifact]")].map((host) => host.id),
    ).toEqual(["artifact-a1-0-0", "artifact-a2-0-0"]);
    const running = parseHtml(
      markup(
        <TurnFragment
          items={items}
          actions={actions}
          status={{ ...status(), running: true }}
        />,
      ),
    );
    expect(running.querySelector("[data-artifact]")).toBeNull();
    expect(running.querySelectorAll(".artifact-pending")).toHaveLength(2);
  });
});

function status(): NonNullable<Parameters<typeof TurnFragment>[0]["status"]> {
  return {
    running: false,
    compacting: false,
    bashRunning: false,
    model: null,
    thinkingLevel: "off",
    thinkingLevels: [],
    contextTokens: null,
    contextTokensEstimated: false,
    queue: [],
    compaction: null,
    compactionError: null,
    tools: [],
    retry: null,
    hasSystemPrompt: false,
    hasActiveTools: false,
    statuses: {},
    widgets: [],
    dialog: null,
    custom: null,
    title: null,
    editorText: [],
    notices: [],
  };
}

describe("visualizations over the session stream", () => {
  function streaming(
    f: Awaited<ReturnType<typeof streamingFixture>>,
    text: string,
  ) {
    const partial = assistantEntry("unused", null, text, 100);
    if (partial.type !== "message" || partial.message.role !== "assistant")
      throw new Error("Invalid partial fixture");
    f.update(
      {
        partial: partial.message,
        status: { ...f.snapshot.status, running: true },
      },
      "activity",
    );
  }

  it("sends a placeholder for the streaming answer and the host once it settles", async () => {
    const f = await streamingFixture();
    const frames = await rawFrames(f);
    // Other regions have frames of their own; only the transcript's matter.
    const next = async () => {
      for (;;) {
        const frame = await frames();
        if (frame.includes('hx-target="#turn')) return frame;
      }
    };
    await next();
    streaming(f, `Drawing\n\n\`\`\`html-ui\n${HOSTILE}`);
    let frame = await next();
    expect(frame).toContain("Creating visualization…");
    expect(frame).not.toContain("data-artifact");
    expect(frame).not.toContain("<script>");
    streaming(f, `Drawing\n\n${fence()}\n\nand prose after it`);
    frame = await next();
    expect(frame).toContain("Creating visualization…");
    expect(frame).toContain("and prose after it");
    expect(frame).not.toContain("data-artifact");
    f.finish(`Drawing\n\n${fence()}\n\nand prose after it`);
    frame = await next();
    expect(frame).toContain('id="artifact-a1-0-0" data-artifact=""');
    expect(frame).not.toContain("Creating visualization…");
    expect(frame).not.toContain("<script>");
  });

  it("moves from the placeholder to one host in the log without touching earlier hosts", async () => {
    const f = await streamingFixture();
    f.finish(fence("<b>earlier</b>"), false);
    const { document, firstFrame } = await open(f);
    await firstFrame;
    const earlier = required(document.getElementById("artifact-a1-0-0"));
    streaming(f, `Drawing\n\n\`\`\`html-ui\n${HOSTILE}`);
    await expect
      .poll(() => document.querySelector("#turn .artifact-pending"))
      .not.toBeNull();
    expect(document.querySelectorAll("[data-artifact]")).toHaveLength(1);
    f.finish(`Drawing\n\n${fence()}`);
    await expect
      .poll(() => document.querySelector("#messages #artifact-a2-0-0"))
      .not.toBeNull();
    expect(document.querySelector(".artifact-pending")).toBeNull();
    expect(document.getElementById("artifact-a1-0-0")).toBe(earlier);
    expect(document.querySelectorAll("[data-artifact]")).toHaveLength(2);
    expect(document.querySelector("#log script")).toBeNull();
    expect(document.title).not.toBe("ran");
  });
});
