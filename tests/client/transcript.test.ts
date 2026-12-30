import {
  answerItem,
  fixtureCalls,
  settledItems,
} from "#/web/fixtures/transcript-items";
import { Item, Items } from "@web/views/Items";
import { describe, expect, it, vi } from "vitest";
import {
  byId,
  click,
  device,
  flush,
  htmxEvent,
  mount,
  query,
  render,
  setGeometry,
  setRect,
} from "./helpers.ts";

// The transcript's scroll position: following the tail while a turn streams,
// holding still when an older page is prepended, the jump button, and the
// copy buttons.

async function load(content = ""): Promise<HTMLElement> {
  mount(
    `<main data-session-id="s1"><div id="log"><div id="messages">${content}</div><div id="turn"></div></div>` +
      '<button type="button" id="jump-to-latest" hidden><span data-new-messages hidden>New messages</span></button></main>',
  );
  const view = byId("log");
  setGeometry(view, { scrollHeight: 2000, clientHeight: 500 });
  const { setUpTranscript } = await import("@web/client/transcript");
  setUpTranscript();
  return view;
}

it("restores a visible fragment even when Back regroups a mid-turn page", async () => {
  const view = await load(
    '<section id="turn-a20" class="turn"><details open class="process-details" id="process-a20"><div id="fragment-a20-part-0" data-fragment-of="entry-a20"><details open id="tool-a"></details></div></details></section>',
  );
  view.scrollTop = 500;
  view.dispatchEvent(new Event("scroll"));
  byId("messages").insertAdjacentHTML(
    "afterbegin",
    '<details class="process-details" id="process-hidden"><div id="entry-hidden"></div></details>',
  );
  setRect(byId("entry-hidden"), { top: -50, bottom: 70, height: 120 });
  setRect(byId("fragment-a20-part-0"), { top: -30, bottom: 400, height: 430 });
  const fragment = document.createDocumentFragment();
  const next = view.cloneNode(true) as HTMLElement;
  fragment.append(next);
  for (const item of next.querySelectorAll("details")) item.open = false;
  setGeometry(next, { scrollHeight: 2400, clientHeight: 500 });
  setRect(query("#log"), { top: 0 });
  const section = next.querySelector("section");
  const process = next.querySelector("#process-a20");
  const card = next.querySelector("#fragment-a20-part-0");
  if (!section || !process || !card) throw new Error("Missing turn");
  section.id = "turn-a4";
  process.id = "process-a4";
  section.insertAdjacentHTML("beforeend", '<div id="entry-a20">Answer</div>');
  setRect(card, { top: -630, height: 430, bottom: -200 });
  htmxEvent(document, "htmx:before:swap", {
    ctx: {
      target: { id: "session-region" },
      request: { headers: { "HX-History-Restore-Request": "true" } },
    },
    tasks: [{ target: "main", fragment }],
  });
  view.replaceWith(fragment);
  htmxEvent(next, "htmx:after:process");
  expect(next.scrollTop).toBe(1800);
  expect(next.querySelectorAll("details[open]")).toHaveLength(2);
  expect(byId("process-hidden").hasAttribute("open")).toBe(false);
  setGeometry(next, { scrollHeight: 3000 });
  htmxEvent(byId("turn"), "htmx:after:settle");
  expect(next.scrollTop).toBe(1800);
});

describe("following the tail", () => {
  it("starts at the end with the jump button hidden", async () => {
    const view = await load();
    expect(view.scrollTop).toBe(2000);
    expect(byId("jump-to-latest").hidden).toBe(true);
  });

  it("shows the jump button once the reader scrolls up, and stops following", async () => {
    const view = await load();
    view.scrollTop = 1000;
    view.dispatchEvent(new Event("scroll"));
    expect(byId("jump-to-latest").hidden).toBe(false);
    setGeometry(view, { scrollHeight: 2400 });
    htmxEvent(byId("turn"), "htmx:after:settle");
    expect(view.scrollTop).toBe(1000);
  });

  it("does not rewrite the jump control on every scroll away from the tail", async () => {
    const view = await load();
    view.scrollTop = 500;
    view.dispatchEvent(new Event("scroll"));
    const changes = new MutationObserver(() => {});
    changes.observe(byId("jump-to-latest"), {
      attributes: true,
      subtree: true,
    });
    view.scrollTop = 600;
    view.dispatchEvent(new Event("scroll"));
    expect(changes.takeRecords()).toHaveLength(0);
    changes.disconnect();
  });

  it("follows again from the end, but only for the log and the turn", async () => {
    const view = await load();
    view.scrollTop = 1000;
    view.dispatchEvent(new Event("scroll"));
    view.scrollTop = 1500;
    view.dispatchEvent(new Event("scroll"));
    expect(byId("jump-to-latest").hidden).toBe(true);
    setGeometry(view, { scrollHeight: 2400 });
    byId("messages").insertAdjacentHTML("beforeend", '<div id="card"></div>');
    htmxEvent(byId("card"), "htmx:after:settle");
    expect(view.scrollTop).toBe(1500);
    htmxEvent(byId("messages"), "htmx:after:settle");
    expect(view.scrollTop).toBe(2400);
  });

  it("follows a frame that updates only what is still in flight", async () => {
    const view = await load();
    byId("turn").innerHTML = '<div id="turn-live"></div>';
    setGeometry(view, { scrollHeight: 2400 });
    htmxEvent(byId("turn-live"), "htmx:after:settle");
    expect(view.scrollTop).toBe(2400);
  });

  it("leaves history untouched on live deltas but applies transitions and paged controls", async () => {
    await load('<button data-history-action="rewind" id="old"></button>');
    byId("turn").innerHTML =
      '<div id="turn-live"></div><span id="session-state" data-running></span>';
    const delta = () => htmxEvent(byId("turn-live"), "htmx:after:settle");
    delta();
    const old = byId("old");
    if (!(old instanceof HTMLButtonElement)) throw new Error("Missing rewind");
    expect(old.disabled && old.hidden).toBe(true);
    const changes = new MutationObserver(() => {});
    changes.observe(old, { attributes: true });
    delta();
    expect(changes.takeRecords()).toHaveLength(0);
    changes.disconnect();
    byId("messages").insertAdjacentHTML(
      "afterbegin",
      '<button data-history-action="rewind" id="older"></button>',
    );
    htmxEvent(byId("messages"), "htmx:after:settle");
    expect(byId("older").hidden).toBe(true);
    byId("session-state").removeAttribute("data-running");
    delta();
    expect(old.disabled || old.hidden || byId("older").hidden).toBe(false);
  });

  it("keeps the reader's place when an older page is prepended", async () => {
    const view = await load('<div class="load-earlier"></div>');
    view.scrollTop = 100;
    view.dispatchEvent(new Event("scroll"));
    htmxEvent(document.body, "htmx:before:swap", {
      tasks: [{ target: query(".load-earlier") }],
    });
    setGeometry(view, { scrollHeight: 3000 });
    htmxEvent(byId("messages"), "htmx:after:settle");
    expect(view.scrollTop).toBe(1100);
  });

  it.each([false, true])(
    "anchors the first visible row across a page-spanning activity group (open: %s)",
    async (open) => {
      const activity = (id: string) =>
        `<details class="process-details" data-activity="{}" ${open ? "open" : ""}><summary>Activity</summary><div id="entry-${id}"></div></details>`;
      const view = await load(
        `<div class="load-earlier"></div>${activity("current")}<div id="entry-prose">Answer</div>`,
      );
      view.scrollTop = 0;
      view.dispatchEvent(new Event("scroll"));
      const current = byId("entry-current");
      // Chromium can measure a row inside closed details until joining the
      // group hides the entire continuation, including its summary.
      setRect(current, { top: 70, bottom: 120, height: 50 });
      setRect(byId("entry-prose"), { top: 130, bottom: 190, height: 60 });
      const loader = query(".load-earlier");
      htmxEvent(document.body, "htmx:before:swap", {
        tasks: [{ target: loader }],
      });
      loader.outerHTML = activity("older");
      setRect(current, open ? { top: 870, bottom: 920, height: 50 } : {});
      setRect(byId("entry-prose"), { top: 1030, bottom: 1090, height: 60 });
      setGeometry(view, { scrollHeight: 3000 });
      htmxEvent(query(".process-details"), "htmx:after:settle");
      expect(current.closest(".is-continuation")).not.toBeNull();
      expect(view.scrollTop).toBe(open ? 800 : 900);
    },
  );

  it.each(["removed", "collapsed", "zero height"])(
    "uses the page height change when the reading anchor is %s during a prepend",
    async (change) => {
      const view = await load(
        '<div class="load-earlier"></div><details open><div id="entry-row"></div></details>',
      );
      view.scrollTop = 20;
      view.dispatchEvent(new Event("scroll"));
      const row = byId("entry-row");
      setRect(row, { top: 60, bottom: 120, height: 60 });
      htmxEvent(document.body, "htmx:before:swap", {
        tasks: [{ target: query(".load-earlier") }],
      });
      if (change === "removed") row.remove();
      else if (change === "collapsed") query("details").removeAttribute("open");
      else setRect(row, {});
      setGeometry(view, { scrollHeight: 3000 });
      htmxEvent(byId("messages"), "htmx:after:settle");
      expect(view.scrollTop).toBe(1020);
    },
  );

  it("jumps to the end smoothly, or at once for reduced motion", async () => {
    const view = await load();
    const scrollTo = vi.spyOn(view, "scrollTo").mockImplementation(() => {});
    click(byId("jump-to-latest"));
    expect(scrollTo).toHaveBeenLastCalledWith({
      top: 2000,
      behavior: "smooth",
    });
    device({ prefersReducedMotion: "reduce" });
    click(byId("jump-to-latest"));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 2000, behavior: "auto" });
  });
});

describe("live-to-settled handoff", () => {
  it.each([false, true])(
    "keeps the latest reading position across both swaps (process open: %s)",
    async (open) => {
      const view = await load();
      byId("turn").innerHTML = '<div id="entry-reading">Reading this</div>';
      view.scrollTop = 1000;
      view.dispatchEvent(new Event("scroll"));
      // A scroll can reach the DOM before its queued scroll event is delivered.
      view.scrollTop = 900;
      vi.spyOn(byId("entry-reading"), "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -20, 600, 100),
      );
      const fragment = document.createDocumentFragment();
      const template = document.createElement("template");
      template.innerHTML = `<details class="process-details" ${open ? "open" : ""}><summary>Process</summary><div id="entry-reading">Reading this</div></details>`;
      fragment.append(template.content);
      const ctx = {};
      htmxEvent(document.body, "htmx:before:swap", {
        ctx,
        tasks: [
          {
            target: byId("messages"),
            swapSpec: { style: "beforeend" },
            fragment,
          },
          { target: byId("turn"), swapSpec: { style: "innerMorph" } },
        ],
      });
      byId("messages").append(fragment);
      htmxEvent(byId("messages"), "htmx:after:settle");
      byId("turn").replaceChildren();
      // Removal can clamp the viewport and report a spurious return to the tail.
      setGeometry(view, { scrollHeight: 500 });
      view.scrollTop = 0;
      view.dispatchEvent(new Event("scroll"));
      htmxEvent(byId("turn"), "htmx:after:settle");
      vi.spyOn(byId("entry-reading"), "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 880, 600, 100),
      );
      setGeometry(view, { scrollHeight: 2000 });
      htmxEvent(document.body, "htmx:after:swap", { ctx });
      expect(query(".process-details").hasAttribute("open")).toBe(true);
      expect(view.scrollTop).toBe(900);
      expect(byId("jump-to-latest").hidden).toBe(false);
      // Later updates must not mistake the handoff's clamp for reattachment.
      setGeometry(view, { scrollHeight: 2400 });
      htmxEvent(byId("turn"), "htmx:after:settle");
      expect(view.scrollTop).toBe(900);
    },
  );

  it.each([false, true])(
    "keeps prose anchored without opening adjacent activity (partial: %s)",
    async (partial) => {
      const view = await load();
      const before = {
        ...answerItem,
        entryId: "before",
        blocks: [
          {
            kind: "thinking" as const,
            text: "Earlier reasoning",
            index: 0,
            deferred: false,
          },
        ],
      };
      const final = {
        ...answerItem,
        entryId: "final",
        blocks: [
          {
            kind: "thinking" as const,
            text: "Final reasoning",
            index: 0,
            deferred: false,
          },
          { kind: "text" as const, text: "Answer" },
        ],
      };
      const items = [
        {
          kind: "user" as const,
          entryId: "u",
          text: "Question",
          images: [],
          timestamp: answerItem.timestamp,
        },
        before,
        final,
      ];
      const actions = {
        sessionId: "s1",
        cwd: "/repo",
        starred: new Set<string>(),
      };
      byId("turn").innerHTML = render(
        Items({
          items: [
            ...items.slice(0, -1),
            { ...final, entryId: partial ? "partial" : "final" },
          ],
          actions: { ...actions, live: true },
        }),
      );
      view.scrollTop = 1000;
      view.dispatchEvent(new Event("scroll"));
      const liveId = partial
        ? `entry-partial-${String(Date.parse(final.timestamp))}`
        : "entry-final";
      vi.spyOn(byId(liveId), "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -20, 600, 300),
      );
      // Even if the folded reasoning reports a box in the viewport, it
      // must not be opened. For a partial reply use the preceding prompt.
      setRect(byId("entry-before"), { top: -20, bottom: 80, height: 100 });
      setRect(byId("entry-u"), { top: -180, bottom: -80, height: 100 });
      const template = document.createElement("template");
      template.innerHTML = render(Items({ items, actions }));
      const ctx = {};
      htmxEvent(document.body, "htmx:before:swap", {
        ctx,
        tasks: [
          {
            target: byId("messages"),
            swapSpec: { style: "beforeend" },
            fragment: template.content,
          },
          { target: byId("turn"), swapSpec: { style: "innerMorph" } },
        ],
      });
      byId("messages").append(template.content);
      byId("turn").replaceChildren();
      const anchor = partial ? "entry-u" : "entry-final";
      vi.spyOn(byId(anchor), "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, partial ? -150 : 10, 600, 100),
      );
      htmxEvent(document.body, "htmx:after:swap", { ctx });
      expect(query(".process-details").hasAttribute("open")).toBe(false);
      expect(view.scrollTop).toBe(1030);
    },
  );

  it("leaves the default collapse and tail following alone for attached readers", async () => {
    const view = await load();
    byId("turn").innerHTML = '<div id="entry-reading">Reading this</div>';
    const template = document.createElement("template");
    template.innerHTML =
      '<details class="process-details"><summary>Process</summary><div id="entry-reading">Reading this</div></details>';
    const ctx = {};
    htmxEvent(document.body, "htmx:before:swap", {
      ctx,
      tasks: [
        {
          target: byId("messages"),
          swapSpec: { style: "beforeend" },
          fragment: template.content,
        },
        { target: byId("turn"), swapSpec: { style: "innerMorph" } },
      ],
    });
    byId("messages").append(template.content);
    byId("turn").replaceChildren();
    setGeometry(view, { scrollHeight: 1200 });
    view.scrollTop = 700;
    view.dispatchEvent(new Event("scroll"));
    htmxEvent(byId("turn"), "htmx:after:settle");
    htmxEvent(document.body, "htmx:after:swap", { ctx });
    expect(query(".process-details").hasAttribute("open")).toBe(false);
    expect(view.scrollTop).toBe(1200);
  });
});

describe("saved transcript updates", () => {
  it("anchors a detached reader and labels the existing jump button until they return to the tail", async () => {
    const view = await load(
      '<div id="entry-old">Old content</div><details><div id="entry-hidden"></div></details><div id="entry-reading">Reading this</div>',
    );
    view.scrollTop = 1000;
    view.dispatchEvent(new Event("scroll"));
    vi.spyOn(byId("entry-old"), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, -400, 600, 100),
    );
    setRect(byId("entry-hidden"), { top: 10, bottom: 70, height: 60 });
    let readingTop = 30;
    vi.spyOn(byId("entry-reading"), "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, readingTop, 600, 100),
    );
    view.dispatchEvent(new Event("web-pi:saved-before"));
    readingTop = 190;
    setGeometry(view, { scrollHeight: 2400 });
    htmxEvent(byId("messages"), "htmx:after:settle");
    view.dispatchEvent(
      new CustomEvent("web-pi:saved-after", { detail: { content: true } }),
    );
    expect(view.scrollTop).toBe(1160);
    expect(byId("jump-to-latest").hidden).toBe(false);
    expect(query("[data-new-messages]").hidden).toBe(false);
    expect(byId("jump-to-latest").getAttribute("aria-label")).toBe(
      "New messages — jump to latest",
    );
    expect(document.querySelectorAll("#jump-to-latest")).toHaveLength(1);
    view.scrollTop = 1900;
    view.dispatchEvent(new Event("scroll"));
    expect(byId("jump-to-latest").hidden).toBe(true);
    expect(query("[data-new-messages]").hidden).toBe(true);
  });

  it("keeps a detached reader's place without a label when nothing new was said", async () => {
    const view = await load('<div id="entry-reading">Reading this</div>');
    view.scrollTop = 1000;
    view.dispatchEvent(new Event("scroll"));
    let readingTop = 30;
    vi.spyOn(byId("entry-reading"), "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, readingTop, 600, 100),
    );
    view.dispatchEvent(new Event("web-pi:saved-before"));
    readingTop = 50;
    view.dispatchEvent(
      new CustomEvent("web-pi:saved-after", { detail: { content: false } }),
    );
    expect(view.scrollTop).toBe(1020);
    expect(byId("jump-to-latest").hidden).toBe(false);
    expect(query("[data-new-messages]").hidden).toBe(true);
    expect(byId("jump-to-latest").getAttribute("aria-label")).toBe(
      "Jump to latest",
    );
  });

  it("follows saved additions at the tail without advertising unread messages", async () => {
    const view = await load();
    view.dispatchEvent(new Event("web-pi:saved-before"));
    setGeometry(view, { scrollHeight: 2500 });
    htmxEvent(byId("messages"), "htmx:after:settle");
    view.dispatchEvent(new Event("web-pi:saved-after"));
    expect(view.scrollTop).toBe(2500);
    expect(byId("jump-to-latest").hidden).toBe(true);
    expect(query("[data-new-messages]").hidden).toBe(true);
  });
});

describe("copy buttons", () => {
  it("copies a rendered assistant's source and restores its feedback", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    await load(
      render(
        Item({
          item: answerItem,
          actions: {
            sessionId: "s1",
            cwd: "/repo/one",
            starred: new Set(),
          },
        }),
      ),
    );
    const copy = query("[data-copy]");
    click(copy);
    await flush();
    expect(write).toHaveBeenCalledWith(
      answerItem.blocks
        .filter((block) => block.kind === "text")
        .map((block) => block.text)
        .join("\n"),
    );
    expect(copy.dataset["copied"]).toBe("1");
    expect(copy.querySelector("[data-copy-done]")?.textContent).toBe("Copied");
    vi.advanceTimersByTime(1500);
    expect(copy.dataset["copied"]).toBeUndefined();
    expect(copy.querySelector("[data-copy-idle]")?.textContent).toBe("Copy");
  });

  it("copies a message and shows Copied for a moment", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    await load(
      '<div><div data-copy-source>the answer</div><button type="button" data-copy>Copy</button></div>',
    );
    click(query("[data-copy]"));
    await flush();
    expect(write).toHaveBeenCalledWith("the answer");
    expect(query("[data-copy]").textContent).toBe("Copied");
    expect(query("[data-copy]").dataset["copied"]).toBe("1");
    vi.advanceTimersByTime(1500);
    expect(query("[data-copy]").textContent).toBe("Copy");
    expect(query("[data-copy]").dataset["copied"]).toBeUndefined();
  });

  it("shows Copied until 1.5s after the last of two quick clicks, then Copy", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await load(
      '<div><div data-copy-source>the answer</div><button type="button" data-copy>Copy</button></div>',
    );
    click(query("[data-copy]"));
    await flush();
    vi.advanceTimersByTime(500);
    click(query("[data-copy]"));
    await flush();
    vi.advanceTimersByTime(1000);
    expect(query("[data-copy]").textContent).toBe("Copied");
    expect(query("[data-copy]").dataset["copied"]).toBe("1");
    vi.advanceTimersByTime(500);
    expect(query("[data-copy]").textContent).toBe("Copy");
    expect(query("[data-copy]").dataset["copied"]).toBeUndefined();
  });

  it("keeps a two-icon button's markup and does not open the summary it sits in", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await load(
      "<details><summary><span data-copy-source>x</span>" +
        '<button type="button" data-copy><span data-copy-idle>a</span><span data-copy-done hidden>b</span></button></summary></details>',
    );
    expect(click(query("[data-copy]")).defaultPrevented).toBe(true);
    await flush();
    expect(
      query("[data-copy]").querySelector("[data-copy-idle]"),
    ).not.toBeNull();
    expect(query("[data-copy]").dataset["copied"]).toBe("1");
  });

  it("copies the code verbatim, including its trailing newline", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    await load(
      '<div class="markdown-code-block"><button type="button" data-copy-code>Copy</button>' +
        "<pre><code>const a = 1;\nconst b = 2;\n</code></pre></div>",
    );
    click(query("[data-copy-code]"));
    await flush();
    expect(write).toHaveBeenCalledWith("const a = 1;\nconst b = 2;\n");
  });

  it.each([false, true])(
    "keeps mermaid source escaped and copyable with live = %s",
    async (live) => {
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue(undefined);
      const source = 'graph TD;\nA["<script>alert(1)</script> & label"]';
      const content = render(
        Item({
          item: {
            ...answerItem,
            blocks: [
              { kind: "text", text: `\`\`\`mermaid\n${source}\n\`\`\`` },
            ],
          },
          actions: {
            sessionId: "s1",
            cwd: "/repo/one",
            starred: new Set(),
            live,
          },
        }),
      );
      await load(live ? "" : content);
      if (live) {
        byId("turn").innerHTML = `<div id="turn-live">${content}</div>`;
        htmxEvent(byId("turn"), "htmx:after:settle");
      }
      const block = query(".markdown-code-block");
      expect(block.querySelector("script")).toBeNull();
      expect(block.textContent).toContain("<script>alert(1)</script> & label");
      expect(block.querySelectorAll("button")).toHaveLength(1);
      const copy = query("[data-copy-code]");
      expect(copy.textContent).toBe("Copy");
      expect(copy.hasAttribute("disabled")).toBe(false);
      expect(query("code").childElementCount).toBe(0);
      click(copy);
      await flush();
      expect(write).toHaveBeenCalledWith(source);
    },
  );

  it("does nothing visible when the clipboard refuses", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("no"),
    );
    await load(
      '<div><div data-copy-source>x</div><button type="button" data-copy>Copy</button></div>',
    );
    click(query("[data-copy]"));
    await flush();
    expect(query("[data-copy]").dataset["copied"]).toBeUndefined();
  });
});

describe("transcript owner replacement", () => {
  it("initializes a replacement log and stops listening to the old owner", async () => {
    const old = await load();
    const oldJump = byId("jump-to-latest");
    mount(
      '<main><div id="log"><div id="messages"></div><div id="turn"></div></div><button id="jump-to-latest" hidden></button></main>',
    );
    const view = byId("log");
    setGeometry(view, { scrollHeight: 3000, clientHeight: 500 });
    htmxEvent(document.body, "htmx:after:process");
    expect(view.scrollTop).toBe(3000);
    old.scrollTop = 500;
    old.dispatchEvent(new Event("scroll"));
    expect(oldJump.hidden).toBe(true);
    view.scrollTop = 1500;
    view.dispatchEvent(new Event("scroll"));
    expect(byId("jump-to-latest").hidden).toBe(false);
    htmxEvent(byId("turn"), "htmx:after:settle");
    expect(view.scrollTop).toBe(1500);
    htmxEvent(byId("messages"), "htmx:after:process");
    expect(view.scrollTop).toBe(1500);
  });
});

it.each([true, false])(
  "joins activity across a history page, keeping changed files below the reply (rail: %s)",
  async (rail) => {
    const activity = (id: string) => ({
      ...answerItem,
      entryId: id,
      blocks: [
        {
          kind: "tool" as const,
          call: { ...fixtureCalls.editCall, id: "same-call" },
        },
      ],
    });
    await load(render(Items({ items: [activity("newer"), answerItem] })));
    const newer = query(".process-details");
    newer.setAttribute("open", "");
    const page = document.createElement("template");
    page.innerHTML = render(
      Items({
        items: [...settledItems.slice(0, 1), activity("older")],
        actions: { cwd: "/repo", sessionId: "s1", starred: new Set() },
      }),
    );
    if (rail) {
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-history-window", "");
      wrapper.append(page.content);
      byId("messages").prepend(wrapper);
    } else byId("messages").prepend(page.content);
    htmxEvent(query(".turn"), "htmx:after:settle");
    const group = query(".process-details");
    expect(group.querySelector("summary")?.textContent).toBe("2 edits · 2s");
    expect(group.hasAttribute("open")).toBe(true);
    expect(newer.classList.contains("is-continuation")).toBe(true);
    expect(newer.id).not.toBe(group.id);
    expect(newer.querySelector(".tool-card")?.id).not.toBe(
      group.querySelector(".tool-card")?.id,
    );
    expect(byId("entry-a2").closest("details")).toBeNull();
    expect(
      byId("entry-a2").nextElementSibling?.classList.contains("written-files"),
    ).toBe(true);
    group.removeAttribute("open");
    group.dispatchEvent(new Event("toggle"));
    expect(newer.hasAttribute("open")).toBe(false);
  },
);
