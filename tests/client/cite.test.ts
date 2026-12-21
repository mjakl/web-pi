import { required } from "#/web/helpers";
import type { AssistantBlock } from "@core/transcript";
import { Composer } from "@web/views/Composer";
import { AssistantMessage } from "@web/views/transcript/assistant";
import { describe, expect, it, vi } from "vitest";
import {
  area,
  byId,
  htmxEvent,
  keydown,
  mount,
  query,
  render,
  type,
} from "./helpers.ts";

function reply(
  id: string,
  blocks: AssistantBlock[] = [
    { kind: "text", text: "First selected line\n\nSecond selected line" },
  ],
) {
  return render(
    AssistantMessage({
      item: {
        kind: "assistant",
        entryId: id,
        model: "model",
        provider: "test",
        blocks,
        stopReason: "stop",
        timestamp: "2026-09-01T00:00:00Z",
      },
    }),
  );
}

async function page() {
  mount(
    `<main data-session-id="s1"><div id="log">${reply("a1")}${reply("a2")}</div>${render(Composer({ sessionId: "s1", cwd: "/repo" }))}</main>`,
  );
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([
    new DOMRect(100, 100, 200, 20),
  ] as unknown as DOMRectList);
  vi.spyOn(byId("log"), "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 600, 500),
  );
  const { setUpComposer } = await import("@web/client/composer");
  const { setUpTranscript } = await import("@web/client/transcript");
  setUpComposer();
  setUpTranscript();
}

function select(
  start: Node,
  end = start,
  startOffset = 0,
  endOffset = end.textContent?.length ?? 0,
) {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  const selection = required(getSelection());
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

function paragraph(id = "a1") {
  return required(
    query(`[id^="entry-${id}"] .markdown-assistant-message p`).firstChild,
  );
}

function cite() {
  return query(".transcript-cite") as HTMLButtonElement;
}

describe("selection-based Cite", () => {
  it("waits for activation, appends repeated multiline quotes, saves the draft and never submits", async () => {
    await page();
    const submits = vi.fn((event: Event) => {
      event.preventDefault();
    });
    byId("composer").addEventListener("submit", submits);
    type(area(), "Unsent draft");
    area().setSelectionRange(0, 6);
    select(paragraph());
    expect(cite().hidden).toBe(false);
    expect(cite().textContent).toBe("“ Cite");
    expect(cite().querySelector('[aria-hidden="true"]')?.textContent).toBe("“");
    expect(area().value).toBe("Unsent draft");
    cite().click();
    expect(area().value).toBe(
      "Unsent draft\n\nRegarding\n> First selected line\n\n",
    );
    expect(area().selectionStart).toBe(area().value.length);
    expect(document.activeElement).toBe(area());
    byId("log").insertAdjacentHTML(
      "beforeend",
      reply("multi", [
        {
          kind: "text",
          text: "```\nFirst selected line\nSecond selected line\n```",
        },
      ]),
    );
    const code = required(query("#entry-multi code").firstChild);
    select(code, code, 0, required(code.textContent).trimEnd().length);
    cite().click();
    expect(area().value).toBe(
      "Unsent draft\n\nRegarding\n> First selected line\n\nRegarding\n> First selected line\n> Second selected line\n\n",
    );
    vi.advanceTimersByTime(300);
    expect(localStorage.getItem("web-pi:draft:s1")).toBe(area().value);
    expect(
      (query(".composer-action-primary") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(submits).not.toHaveBeenCalled();
  });

  it.each(["", "draft\n", "draft\n\n", "draft\n\n\n"])(
    "preserves existing whitespace when appending to %j",
    async (draft) => {
      await page();
      type(area(), draft);
      select(paragraph());
      cite().click();
      const prefix =
        draft === "" ? "" : draft === "draft\n" ? "draft\n\n" : draft;
      expect(area().value).toBe(
        `${prefix}Regarding\n> First selected line\n\n`,
      );
    },
  );

  it("clears a dismissed selection and revalidates a composer made read-only", async () => {
    await page();
    select(paragraph());
    required(getSelection()).removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(cite().hidden).toBe(true);
    select(paragraph());
    area().readOnly = true;
    cite().click();
    expect(area().value).toBe("");
    expect(cite().hidden).toBe(true);
  });

  it("retains the captured selection when activating by pointer or keyboard", async () => {
    await page();
    select(paragraph());
    const mark = required(cite().querySelector<HTMLElement>("[aria-hidden]"));
    mark.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    required(getSelection()).removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    mark.click();
    expect(area().value).toBe("Regarding\n> First selected line\n\n");
    select(paragraph("a2"));
    keydown(document, "Tab");
    expect(document.activeElement).toBe(cite());
    required(getSelection()).removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    cite().click();
    expect(area().value.match(/Regarding/g)).toHaveLength(2);
    select(paragraph());
    keydown(document, "Escape");
    expect(cite().hidden).toBe(true);
  });

  it("accepts heading, list and paragraph selections at containing-element boundaries", async () => {
    await page();
    byId("log").insertAdjacentHTML(
      "beforeend",
      reply("boundaries", [
        {
          kind: "text",
          text: "## Heading\n\n- First **bold** item\n- Second item\n\nFollowing paragraph",
        },
      ]),
    );
    const answer = query("#entry-boundaries [data-cite-answer]");
    const blocks = required(answer.parentElement);
    select(blocks, blocks, 0, blocks.childNodes.length);
    expect(cite().hidden).toBe(false);
    cite().click();
    expect(area().value).toContain("Heading");
    expect(area().value).toContain("First bold item");
    expect(area().value).toContain("Following paragraph");

    select(
      required(answer.querySelector("li")?.firstChild),
      blocks,
      0,
      blocks.childNodes.length,
    );
    expect(cite().hidden).toBe(false);
  });

  it("keeps file-reference labels and accepts selections crossing incidental controls", async () => {
    await page();
    byId("log").insertAdjacentHTML(
      "beforeend",
      reply("controls", [
        {
          kind: "text",
          text: "Before [the helper](/repo/helper.ts).\n\n```ts\nconst first = 1;\nconst second = 2;\n```\n\nAfter",
        },
      ]),
    );
    const answer = query("#entry-controls [data-cite-answer]");
    select(required(answer.querySelector(".markdown-file-ref")?.firstChild));
    expect(cite().hidden).toBe(false);
    cite().click();
    expect(area().value).toBe("Regarding\n> the helper\n\n");
    select(answer, answer, 0, answer.childNodes.length);
    expect(cite().hidden).toBe(false);
    select(required(answer.querySelector("[data-copy-code]")?.firstChild));
    expect(cite().hidden).toBe(true);
  });

  it("rejects thinking, unrelated DOM and selections crossing replies", async () => {
    await page();
    byId("log").insertAdjacentHTML(
      "beforeend",
      reply("mixed", [
        {
          kind: "thinking",
          index: 0,
          deferred: false,
          text: "Private reasoning",
        },
        { kind: "text", text: "Answer" },
        {
          kind: "tool",
          call: {
            id: "tool",
            name: "bash",
            arguments: {},
            preview: "tool output",
          },
        },
        { kind: "text", text: "Final answer" },
      ]),
    );
    select(required(query(".thinking-body p").firstChild));
    expect(cite().hidden).toBe(true);
    select(paragraph(), paragraph("a2"));
    expect(cite().hidden).toBe(true);
    select(required(query(".assistant-model-name").firstChild));
    expect(cite().hidden).toBe(true);
    select(required(query(".tool-input").firstChild));
    expect(cite().hidden).toBe(true);
    const answer = query("#entry-mixed [data-cite-answer]");
    const final = query("#entry-mixed [data-cite-answer]:last-child p");
    select(
      required(answer.querySelector("p")?.firstChild),
      required(final.firstChild),
    );
    expect(cite().hidden).toBe(true);
    select(
      required(query(".thinking-body p").firstChild),
      required(answer.querySelector("p")?.firstChild),
    );
    expect(cite().hidden).toBe(true);
    // Merely touching the neighboring thinking/tool nodes is not selecting them.
    const blocks = required(answer.parentElement);
    select(blocks, blocks, 1, 2);
    expect(cite().hidden).toBe(false);
  });

  it.each(["readOnly", "disabled", "absent"])(
    "does not offer Cite with an %s composer",
    async (state) => {
      await page();
      if (state === "absent") area().remove();
      else if (state === "readOnly") area().readOnly = true;
      else area().disabled = true;
      select(paragraph());
      expect(cite().hidden).toBe(true);
    },
  );

  it("accepts new streamed answers but discards changed text and navigation state", async () => {
    await page();
    byId("log").insertAdjacentHTML(
      "beforeend",
      `<div id="turn-live">${reply("partial")}</div>`,
    );
    select(paragraph("partial"));
    expect(cite().hidden).toBe(false);
    paragraph("partial").textContent = "Changed answer";
    cite().click();
    expect(area().value).toBe("");
    select(paragraph("partial"));
    byId("composer").dataset["sessionId"] = "s2";
    cite().click();
    expect(area().value).toBe("");
    htmxEvent(byId("log"), "htmx:before:cleanup");
    expect(document.querySelector(".transcript-cite")).toBeNull();
  });
});

function touch(
  name: string,
  init: PointerEventInit = {},
  target: Node = cite(),
) {
  const event = new PointerEvent(name, {
    pointerType: "touch",
    pointerId: 7,
    isPrimary: true,
    clientX: 12,
    clientY: 470,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

async function touchPage() {
  await page();
  vi.spyOn(cite(), "getBoundingClientRect").mockReturnValue(
    new DOMRect(8, 448, 54, 44),
  );
  vi.spyOn(cite(), "offsetWidth", "get").mockReturnValue(54);
  vi.spyOn(cite(), "offsetHeight", "get").mockReturnValue(44);
  expect(touch("pointerdown", {}, paragraph()).defaultPrevented).toBe(false);
  select(paragraph());
}

describe("touch Cite", () => {
  it("keeps the adjusted selection through scroll and collapse, then appends once on release without focus or click", async () => {
    await touchPage();
    const submits = vi.fn();
    byId("composer").addEventListener("submit", submits);
    type(area(), "Draft");
    touch("pointerdown", {}, byId("log"));
    touch("pointercancel", {}, byId("log"));
    byId("log").dispatchEvent(new Event("scroll"));
    expect(cite().hidden).toBe(false);
    expect(getSelection()?.toString()).toBe("First selected line");
    select(paragraph(), paragraph(), 6, 14);
    const mark = required(cite().firstElementChild);
    touch("pointerdown", {}, mark);
    document.dispatchEvent(new Event("selectionchange"));
    required(getSelection()).removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(document.activeElement).not.toBe(cite());
    expect(cite().hidden).toBe(false);
    touch("pointerup", { pointerId: 8 }, mark);
    expect(area().value).toBe("Draft");
    touch("pointerup", {}, mark);
    expect(area().value).toBe("Draft\n\nRegarding\n> selected\n\n");
    expect(document.activeElement).toBe(area());
    expect(cite().hidden).toBe(true);
    expect(
      mark.dispatchEvent(
        new Event("touchend", { bubbles: true, cancelable: true }),
      ),
    ).toBe(false);
    cite().click();
    select(paragraph("a2"));
    touch("click");
    expect(area().value).toBe("Draft\n\nRegarding\n> selected\n\n");
    expect(submits).not.toHaveBeenCalled();
  });

  it("survives losing button focus during a tap, but not a dismissed selection", async () => {
    await touchPage();
    cite().focus();
    touch("pointerdown");
    cite().blur();
    required(getSelection()).removeAllRanges();
    touch("pointerup");
    expect(area().value).toBe("Regarding\n> First selected line\n\n");
    select(paragraph());
    required(getSelection()).removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    touch("pointerdown");
    touch("pointerup");
    expect(area().value).toBe("Regarding\n> First selected line\n\n");
  });

  it("does not transfer a pending touch to another answer with identical text", async () => {
    await touchPage();
    touch("pointerdown");
    select(paragraph("a2"));
    touch("pointerup");
    touch("click");
    expect(area().value).toBe("");
    expect(cite().hidden).toBe(false);
    touch("pointerdown");
    touch("pointerup");
    expect(area().value).toBe("Regarding\n> First selected line\n\n");
  });

  it("allows retry without reselecting when the log scrolls mid-tap", async () => {
    await touchPage();
    touch("pointerdown");
    byId("log").dispatchEvent(new Event("scroll"));
    touch("pointerup");
    touch("lostpointercapture");
    touch("click");
    cite().click();
    expect(area().value).toBe("");
    expect(getSelection()?.toString()).toBe("First selected line");
    expect(cite().hidden).toBe(false);

    touch("pointerdown");
    touch("pointerup");
    touch("click");
    expect(area().value).toBe("Regarding\n> First selected line\n\n");
  });

  it.each([
    ["drag out and back", () => touch("pointermove", { clientY: 490 })],
    ["release past the edge", () => touch("pointerup", { clientX: 6 })],
    [
      "log scroll with a collapsed selection",
      () => {
        required(getSelection()).removeAllRanges();
        byId("log").dispatchEvent(new Event("scroll"));
      },
    ],
    [
      "log scroll with identical text selected in a different answer",
      () => {
        required(getSelection())
          .getRangeAt(0)
          .selectNodeContents(paragraph("a2"));
        byId("log").dispatchEvent(new Event("scroll"));
      },
    ],
    [
      "log scroll that hides the selection",
      () => {
        vi.spyOn(Range.prototype, "getClientRects").mockReturnValue(
          [] as unknown as DOMRectList,
        );
        byId("log").dispatchEvent(new Event("scroll"));
      },
    ],
    ["viewport resize", () => window.dispatchEvent(new Event("resize"))],
    ["pointer cancellation", () => touch("pointercancel")],
    ["lost capture", () => touch("lostpointercapture")],
    [
      "second finger",
      () => touch("pointerdown", { pointerId: 8, isPrimary: false }),
    ],
    ["outside press", () => touch("pointerdown", {}, byId("log"))],
    ["Escape", () => keydown(document, "Escape")],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
    [
      "changed source",
      () => {
        paragraph().textContent = "Changed";
      },
    ],
    [
      "replaced answer",
      () => {
        byId("entry-a1").outerHTML = reply("a1");
      },
    ],
    [
      "replaced editor",
      () => {
        area().replaceWith(area().cloneNode(true));
      },
    ],
    [
      "read-only editor",
      () => {
        area().readOnly = true;
      },
    ],
    [
      "different session",
      () => {
        query("main").setAttribute("data-session-id", "s2");
      },
    ],
    ["HTMX teardown", () => htmxEvent(byId("log"), "htmx:before:cleanup")],
  ] as const)("never activates after %s", async (_, interrupt) => {
    await touchPage();
    const button = cite();
    touch("pointerdown");
    interrupt();
    touch("pointerup", {}, button);
    button.click();
    expect(area().value).toBe("");
    expect(button.hidden).toBe(true);
  });

  it("places coarse input inside the visible log and switches edges as the viewport changes", async () => {
    const view = Object.assign(new EventTarget(), {
      offsetLeft: 40,
      offsetTop: 20,
      width: 320,
      height: 400,
    });
    vi.stubGlobal("visualViewport", view);
    const media = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(pointer: coarse)" ? { matches: true } : media(query),
    );
    await page();
    vi.spyOn(cite(), "offsetWidth", "get").mockReturnValue(54);
    vi.spyOn(cite(), "offsetHeight", "get").mockReturnValue(44);
    select(paragraph());
    expect(cite().style.left).toBe("48px");
    expect(cite().style.top).toBe("368px");
    view.height = 120;
    view.dispatchEvent(new Event("resize"));
    expect(cite().style.top).toBe("28px");
    view.offsetTop = 150;
    view.dispatchEvent(new Event("scroll"));
    expect(cite().hidden).toBe(true);
    Object.assign(view, {
      offsetTop: 0,
      offsetLeft: 0,
      width: 844,
      height: 600,
    });
    window.dispatchEvent(new Event("resize"));
    expect(cite().hidden).toBe(false);
    expect(cite().style.left).toBe("8px");
    expect(cite().style.top).toBe("448px");
  });
});
