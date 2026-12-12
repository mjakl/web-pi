import { BUILTIN_COMMANDS, rankCommands } from "@core/composer";
import { CommandMenu, Composer, ModelSelector } from "@web/views/Composer";
import { ComposerActionIcon } from "@web/views/icons";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  area,
  byId,
  click,
  field,
  flush,
  frame,
  htmx,
  htmxEvent,
  keydown,
  keyup,
  mockFetch,
  mount,
  query,
  render,
  text,
  type,
} from "./helpers.ts";

// The composer's keyboard, against the markup views/Composer.tsx renders:
// which key sends, which completes a menu, which walks the history, and what
// the primary button does in each state of the session.

function load() {
  return import("@web/client/composer");
}

type Page = {
  sessionId?: string;
  running?: boolean;
  history?: string[];
  answers?: string[];
};

/** The session page as the composer sees it, with the real composer form. */
function page({
  sessionId = "s1",
  running = false,
  history = [],
  answers = [],
}: Page = {}): { submits: SubmitEvent[] } {
  const prompts = history
    .map(
      (entry) =>
        `<div data-role="user"><div data-user-text hidden>${entry}</div></div>`,
    )
    .join("");
  const replies = answers
    .map(
      (answer) =>
        `<div data-role="assistant"><div class="markdown-body">${answer}</div></div>`,
    )
    .join("");
  mount(
    `<main data-session-id="${sessionId}"><div id="toasts"></div>
      <button type="button" id="stats-trigger"></button>
      <div id="log">${prompts}${replies}</div>
      ${render(Composer({ sessionId, cwd: "/repo/one" }))}</main>`,
  );
  byId("status").innerHTML =
    `<span id="session-state" hidden${running ? ' data-running="true"' : ""}></span>`;
  const submits: SubmitEvent[] = [];
  byId("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    submits.push(event);
  });
  return { submits };
}

/** The button's icon is the one the server draws for the same action. */
function drawsItsAction(): void {
  const action = primary().dataset["action"];
  if (
    action !== "send" &&
    action !== "stop" &&
    action !== "steer" &&
    action !== "followup"
  )
    throw new Error(`Unknown action ${String(action)}`);
  expect(primary().querySelector("svg")?.outerHTML).toBe(
    render(ComposerActionIcon({ action })),
  );
}

function primary(): HTMLButtonElement {
  const button = document.querySelector(".composer-action-primary");
  if (!(button instanceof HTMLButtonElement)) throw new Error("no button");
  return button;
}

function running(on: boolean): void {
  byId("session-state").toggleAttribute("data-running", on);
  htmxEvent(byId("status"), "htmx:after:settle");
}

it.each(["idle", "running", "status"])(
  "shows compact session controls only when useful: %s",
  async (state) => {
    window.innerWidth = 390;
    page({ running: state === "running" });
    const footer = document.createElement("footer");
    footer.className = "chat-composer";
    byId("composer").before(footer);
    footer.append(byId("composer"));
    if (state === "status")
      footer.insertAdjacentHTML(
        "beforeend",
        '<div id="shelf" class="extension-status-shelf has-status"><div class="extension-status-line"><span class="extension-status-text">Checking</span></div></div>',
      );
    (await load()).setUpComposer();
    const style = document.createElement("style");
    style.textContent = readFileSync(
      "src/web/styles/areas/composer.css",
      "utf8",
    );
    document.body.append(style);
    expect(getComputedStyle(byId("composer-controls-trigger")).display).toBe(
      state === "idle" ? "none" : "flex",
    );
    if (state === "status")
      expect(byId("shelf-mobile").textContent).toBe("Checking");
  },
);

describe("sending", () => {
  it("sends a file-only draft through the unrestricted attachment field", async () => {
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    const input = field("#image-input");
    expect(input.name).toBe("attachments[]");
    expect(input.hasAttribute("accept")).toBe(false);
    expect(byId("attach-image").getAttribute("aria-label")).toBe(
      "Attach files",
    );
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["notes"], "notes.txt", { type: "text/plain" }),
    );
    input.files = transfer.files;
    input.dispatchEvent(new Event("change"));
    await flush();
    expect(area().value).toBe("");
    expect(primary().disabled).toBe(false);
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
    expect(input.files).toHaveLength(0);
    expect(primary().disabled).toBe(true);
  });

  it("sends on Enter, keeps Shift+Enter as a newline", async () => {
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "hello");
    expect(keydown(area(), "Enter", { shiftKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(submits).toHaveLength(0);
    expect(keydown(area(), "Enter").defaultPrevented).toBe(true);
    expect(submits).toHaveLength(1);
    expect(area().value).toBe("");
  });

  it("queues a follow-up with Alt+Enter", async () => {
    const fetch = mockFetch(() => text(""));
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "later");
    keydown(area(), "Enter", { altKey: true });
    expect(submits).toHaveLength(1);
    const body = fetch.mock.calls[0]?.[1]?.body;
    expect(body instanceof FormData && body.get("behavior")).toBe("followUp");
  });

  it.each([
    [390, 844],
    [844, 390],
  ])("needs a modifier on a %dx%d phone", async (width, height) => {
    vi.spyOn(navigator, "maxTouchPoints", "get").mockReturnValue(5);
    window.innerWidth = width;
    window.innerHeight = height;
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "hello");
    keydown(area(), "Enter");
    expect(submits).toHaveLength(0);
    keydown(area(), "Enter", { ctrlKey: true });
    expect(submits).toHaveLength(1);
  });

  it("ignores Enter while an IME composition is open or just ended", async () => {
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "日本");
    area().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    keydown(area(), "Enter");
    expect(submits).toHaveLength(0);
    area().dispatchEvent(new Event("compositionend", { bubbles: true }));
    keydown(area(), "Enter");
    expect(submits).toHaveLength(0);
    vi.advanceTimersByTime(100);
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
  });

  it("clears the stored draft when submitted", async () => {
    localStorage.setItem("web-pi:draft:s1", "kept");
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    expect(area().value).toBe("kept");
    keydown(area(), "Enter");
    expect(localStorage.getItem("web-pi:draft:s1")).toBeNull();
  });

  it("aborts the turn on Escape in the textarea", async () => {
    const fetch = mockFetch(() => text(""));
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    expect(keydown(area(), "Escape").defaultPrevented).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/sessions/s1/abort", {
      method: "POST",
    });
  });

  it("leaves Escape in the textarea to an open top panel", async () => {
    const fetch = mockFetch(() => text(""));
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="system-panel" class="shell-top-panel" popover="auto"></div>',
    );
    const { setUpComposer } = await load();
    setUpComposer();
    byId("system-panel").showPopover();
    // The browser closes the popover after the key's listeners have run.
    expect(keydown(area(), "Escape").defaultPrevented).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the primary button", () => {
  it("is disabled until there is text, and sends by click", async () => {
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    expect(primary().disabled).toBe(true);
    expect(primary().dataset["action"]).toBe("send");
    drawsItsAction();
    type(area(), "go");
    expect(primary().disabled).toBe(false);
    primary().click();
    expect(area().value).toBe("");
  });

  it("steers while a turn runs, queues while Alt is held, stops when empty", async () => {
    page({ running: true });
    const { setUpComposer } = await load();
    setUpComposer();
    expect(primary().dataset["action"]).toBe("stop");
    drawsItsAction();
    expect(primary().disabled).toBe(false);
    expect(primary().getAttribute("aria-label")).toBe("Stop agent");
    type(area(), "change course");
    expect(primary().dataset["action"]).toBe("steer");
    drawsItsAction();
    keydown(document.body, "Alt", { altKey: true });
    expect(primary().dataset["action"]).toBe("followup");
    drawsItsAction();
    expect(primary().dataset["behavior"]).toBe("followUp");
    expect(primary().getAttribute("aria-label")).toBe("Queue");
    keyup(document.body, "Alt");
    expect(primary().dataset["action"]).toBe("steer");
    keydown(document.body, "Alt", { altKey: true });
    window.dispatchEvent(new Event("blur"));
    expect(primary().dataset["action"]).toBe("steer");
  });

  it("does not stop a run on a repeated tap immediately after Steer", async () => {
    const fetch = mockFetch(() => text(""));
    page({ running: true });
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "change course");
    primary().click();
    expect(area().value).toBe("");
    expect(primary().getAttribute("aria-label")).toBe("Stop agent");
    click(primary(), { detail: 1 }); // A touch sequence may not increment detail.
    expect(fetch).not.toHaveBeenCalledWith("/sessions/s1/abort", {
      method: "POST",
    });
    vi.advanceTimersByTime(600);
    click(primary(), { detail: 1 });
    expect(fetch).toHaveBeenCalledWith("/sessions/s1/abort", {
      method: "POST",
    });
  });

  it("aborts instead of submitting while it shows stop", async () => {
    const fetch = mockFetch(() => text(""));
    const { submits } = page({ running: true });
    const { setUpComposer } = await load();
    setUpComposer();
    expect(click(primary()).defaultPrevented).toBe(true);
    expect(submits).toHaveLength(0);
    expect(fetch).toHaveBeenCalledWith("/sessions/s1/abort", {
      method: "POST",
    });
  });

  it("mirrors the session state onto the form and the model selector", async () => {
    page();
    byId("composer").insertAdjacentHTML(
      "beforeend",
      render(
        ModelSelector({ pick: { models: [], current: null, levels: [] } }),
      ),
    );
    const { setUpComposer } = await load();
    setUpComposer();
    running(true);
    expect(byId("composer").hasAttribute("data-running")).toBe(true);
    expect(byId("model-selector").classList.contains("is-disabled")).toBe(true);
    expect((byId("model-trigger") as HTMLButtonElement).disabled).toBe(true);
    expect(byId("composer-running-note").textContent).toBe("Agent running");
    running(false);
    expect(byId("composer").hasAttribute("data-running")).toBe(false);
    expect((byId("model-trigger") as HTMLButtonElement).disabled).toBe(false);
    expect(byId("composer-running-note").textContent).toBe("");
  });
});

describe("local built-ins", () => {
  it("runs /session from the Send button without posting", async () => {
    const fetch = mockFetch(() => text(""));
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    let opened = 0;
    byId("stats-trigger").addEventListener("click", () => {
      opened += 1;
    });
    type(area(), "/session");
    primary().click();
    expect(opened).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(area().value).toBe("");
  });

  it("copies the last answer on /copy and says so", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    const fetch = mockFetch(() => text("  **the last one**\n "));
    page({ answers: ["first", "wrong DOM answer"] });
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "/copy");
    keydown(area(), "Enter");
    await flush();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/sessions/s1/last-assistant-text",
    );
    expect(write).toHaveBeenCalledWith("  **the last one**\n ");
    expect(byId("toasts").textContent).toContain("Answer copied.");
    expect(area().value).toBe("");
  });

  it("warns on /copy with nothing to copy", async () => {
    mockFetch(() => text(""));
    const write = vi.spyOn(navigator.clipboard, "writeText");
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "/copy");
    keydown(area(), "Enter");
    await flush();
    expect(write).not.toHaveBeenCalled();
    expect(byId("toasts").textContent).toContain("No answer to copy yet.");
    expect(area().value).toBe("");
    query("#composer-recovery button").click();
    expect(area().value).toBe("/copy");
  });

  it.each(["clipboard rejected", "clipboard unavailable", "lookup rejected"])(
    "retains /copy when %s",
    async (failure) => {
      mockFetch(() =>
        text("raw answer", failure === "lookup rejected" ? 500 : 200),
      );
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockRejectedValue(new Error("denied"));
      if (failure === "clipboard unavailable")
        vi.spyOn(navigator, "clipboard", "get").mockReturnValue(
          undefined as never,
        );
      page();
      const { setUpComposer } = await load();
      setUpComposer();
      type(area(), "/copy");
      primary().click();
      expect(area().value).toBe("");
      await flush();
      query("#composer-recovery button").click();
      expect(area().value).toBe("/copy");
      expect(byId("toasts").textContent).toContain(
        failure === "lookup rejected"
          ? "Could not load the answer to copy."
          : "Could not reach the clipboard.",
      );
      if (failure !== "clipboard rejected")
        expect(write).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["opens", true],
    ["does not open", false],
  ])(
    "%s the dialog a receipt names when the reader stayed: %s",
    async (_, stayed) => {
      mockFetch(
        () =>
          new Response(
            '{"accepted":true,"dialog":"/sessions/s1/processes"}\n',
            { headers: { "Content-Type": "application/x-ndjson" } },
          ),
      );
      page();
      const { setUpComposer } = await load();
      setUpComposer();
      type(area(), "/ps");
      primary().click();
      if (!stayed) byId("composer").remove();
      await flush();
      expect(
        htmx().ajax.mock.calls.filter(
          ([, url]) => url === "/sessions/s1/processes",
        ),
      ).toEqual(
        stayed
          ? [
              [
                "GET",
                "/sessions/s1/processes",
                { source: "#dialogs", target: "#dialogs", swap: "innerHTML" },
              ],
            ]
          : [],
      );
    },
  );

  it("sends another draft before a clipboard failure and recovers only the copy", async () => {
    const pending = Promise.withResolvers<undefined>();
    const fetch = mockFetch((url) =>
      url.endsWith("/last-assistant-text")
        ? text("answer")
        : new Response('{"accepted":true}\n', {
            headers: { "Content-Type": "application/x-ndjson" },
          }),
    );
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockReturnValue(pending.promise);
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "/copy");
    primary().click();
    expect(area().value).toBe("");
    await flush();
    expect(write).toHaveBeenCalledOnce();
    type(area(), "send while the clipboard is busy");
    primary().click();
    const body = fetch.mock.calls.find(
      ([, init]) => init?.method === "POST",
    )?.[1]?.body;
    expect(body instanceof FormData && body.get("text")).toBe(
      "send while the clipboard is busy",
    );
    expect(area().value).toBe("");
    type(area(), "keep my newer draft");
    pending.reject(new Error("denied"));
    await flush();
    const restore = query("#composer-recovery button");
    expect(restore.hasAttribute("disabled")).toBe(true);
    expect(area().value).toBe("keep my newer draft");
    type(area(), "");
    restore.click();
    expect(area().value).toBe("/copy");
  });

  it("does not clear a newly typed /copy when an earlier clipboard write finishes", async () => {
    mockFetch(() => text("raw answer"));
    let finish: (() => void) | undefined;
    const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "/copy");
    keydown(area(), "Enter");
    await flush();
    expect(write).toHaveBeenCalledOnce();
    type(area(), "different");
    type(area(), "/copy");
    finish?.();
    await flush();
    expect(area().value).toBe("/copy");
    expect(byId("toasts").textContent).toContain("Answer copied.");
  });
});

describe("the slash menu", () => {
  const menuFor = (query: string) =>
    render(
      CommandMenu({ commands: rankCommands(BUILTIN_COMMANDS, query), query }),
    );

  async function openMenu(typed: string): Promise<void> {
    type(area(), typed);
    await vi.advanceTimersByTimeAsync(80);
    await flush();
  }

  it("fetches the commands after a pause and walks them with the arrows", async () => {
    const fetch = mockFetch((url) => {
      const query = new URL(url, "http://x").searchParams.get("q") ?? "";
      return text(menuFor(query));
    });
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    await openMenu("/c");
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]?.[0])).toBe("/sessions/s1/commands?q=c");
    const menu = byId("slash-menu");
    expect(menu.hidden).toBe(false);
    const items = [...menu.querySelectorAll<HTMLElement>("[data-command]")];
    expect(items[0]?.dataset["active"]).toBe("true");
    keydown(area(), "ArrowDown");
    expect(items[0]?.dataset["active"]).toBeUndefined();
    expect(items[1]?.dataset["active"]).toBe("true");
    keydown(area(), "ArrowUp");
    keydown(area(), "ArrowUp");
    expect(items[0]?.dataset["active"]).toBe("true");
  });

  it("completes the highlighted command with Tab and with Enter", async () => {
    mockFetch(() => text(menuFor("co")));
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    await openMenu("/co");
    keydown(area(), "ArrowDown");
    expect(keydown(area(), "Enter").defaultPrevented).toBe(true);
    expect(submits).toHaveLength(0);
    expect(area().value).toBe("/copy ");
    expect(byId("slash-menu").hidden).toBe(true);

    await openMenu("/co");
    keydown(area(), "Tab");
    expect(area().value).toBe("/compact ");
  });

  it("runs a fully typed built-in on Enter instead of completing", async () => {
    mockFetch(() => text(menuFor("compact")));
    const { submits } = page();
    const { setUpComposer } = await load();
    setUpComposer();
    await openMenu("/compact");
    expect(byId("slash-menu").hidden).toBe(false);
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
    expect(area().value).toBe("");
  });

  it("closes on Escape and when the text stops being a command", async () => {
    mockFetch(() => text(menuFor("")));
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    await openMenu("/");
    expect(keydown(area(), "Escape").defaultPrevented).toBe(true);
    expect(byId("slash-menu").hidden).toBe(true);
    await openMenu("/");
    expect(byId("slash-menu").hidden).toBe(false);
    type(area(), "/name it");
    expect(byId("slash-menu").hidden).toBe(true);
  });

  it("drops a reply that arrives after the text changed", async () => {
    mockFetch(() => text(menuFor("")));
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "/");
    vi.advanceTimersByTime(80);
    type(area(), "plain text now");
    await flush();
    expect(byId("slash-menu").hidden).toBe(true);
  });

  it("applies a command on mouse down without moving focus", async () => {
    mockFetch(() => text(menuFor("")));
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    await openMenu("/");
    const item = query('[data-command="name"]');
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    item.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(area().value).toBe("/name ");
  });
});

describe("history", () => {
  it("walks back through earlier prompts from an empty box", async () => {
    page({ history: ["one", "two", "two", "three"] });
    const { setUpComposer } = await load();
    setUpComposer();
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("three");
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("two");
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("one");
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("one");
    keydown(area(), "ArrowDown");
    expect(area().value).toBe("two");
    keydown(area(), "ArrowDown");
    keydown(area(), "ArrowDown");
    expect(area().value).toBe("");
  });

  it("stays out of the way of typed text", async () => {
    page({ history: ["one"] });
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "draft");
    expect(keydown(area(), "ArrowUp").defaultPrevented).toBe(false);
    expect(area().value).toBe("draft");
  });

  it("ends the cycle on any edit", async () => {
    page({ history: ["one", "two"] });
    const { setUpComposer } = await load();
    setUpComposer();
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("two");
    type(area(), "two!");
    expect(keydown(area(), "ArrowUp").defaultPrevented).toBe(false);
    expect(area().value).toBe("two!");
  });
});

describe("mentions and hints", () => {
  it("inserts a file panel chip at the caret", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<button type="button" data-mention="src/a b.ts">@</button>' +
        '<button type="button" data-mention="docs" data-mention-dir="1">@</button>',
    );
    const { setUpComposer } = await load();
    setUpComposer();
    type(area(), "see ");
    click(query('[data-mention="src/a b.ts"]'));
    expect(area().value).toBe('see @"src/a b.ts" ');
    click(query('[data-mention="docs"]'));
    expect(area().value).toBe('see @"src/a b.ts" @docs/');
  });

  it("names shell mode while the text starts with a bang", async () => {
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    const hint = byId("shell-hint");
    type(area(), "!ls");
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe("Shell · output sent to model");
    type(area(), "!!ls");
    expect(hint.textContent).toBe("Shell · output stays local");
    type(area(), "plain");
    expect(hint.hidden).toBe(true);
  });

  it("re-reads a textarea the server swapped in", async () => {
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    const fresh = area();
    fresh.value = "recalled text";
    htmxEvent(query(".composer-surface"), "htmx:after:settle");
    expect(primary().disabled).toBe(false);
  });

  it("hands the composer the caret on a pointer device", async () => {
    page();
    const { setUpComposer } = await load();
    setUpComposer();
    frame();
    expect(document.activeElement).toBe(area());
  });
});

describe("the model menu", () => {
  const models = Array.from({ length: 9 }, (_, index) => ({
    provider: index < 5 ? "anthropic" : "openai",
    id: `m${String(index)}`,
    name: index === 0 ? "Claude Opus" : `Model ${String(index)}`,
    thinkingLevels: [],
    contextWindow: 200_000,
    reasoning: false,
  }));

  it("filters the list and forgets the filter when the menu closes", async () => {
    page();
    byId("composer").insertAdjacentHTML(
      "beforeend",
      render(ModelSelector({ pick: { models, current: null, levels: [] } })),
    );
    const { setUpComposer } = await load();
    setUpComposer();
    const filter = field("#model-filter");
    type(filter, "opus");
    const options = [
      ...document.querySelectorAll<HTMLElement>("[data-model-name]"),
    ];
    expect(options.filter((option) => !option.hidden)).toHaveLength(1);
    expect(query('[data-provider="openai"]').hidden).toBe(true);
    const menu = byId("model-menu");
    menu.showPopover();
    expect(byId("model-trigger").getAttribute("aria-expanded")).toBe("true");
    menu.hidePopover();
    expect(byId("model-trigger").getAttribute("aria-expanded")).toBe("false");
    expect(filter.value).toBe("");
    expect(options.filter((option) => !option.hidden)).toHaveLength(9);
  });
});

describe("the drop zone", () => {
  function drag(name: string, files = true, file?: File): Event {
    const transfer = new DataTransfer();
    if (files)
      transfer.items.add(
        file ?? new File(["x"], "a.png", { type: "image/png" }),
      );
    // A browser lists "Files" among the types; happy-dom lists the MIME types.
    Object.defineProperty(transfer, "types", { value: files ? ["Files"] : [] });
    // happy-dom's DragEvent is a bare Event, so the transfer rides on top.
    const event = Object.assign(
      new Event(name, { bubbles: true, cancelable: true }),
      { dataTransfer: transfer },
    );
    query(".chat-window").dispatchEvent(event);
    return event;
  }

  it("shows the overlay while files hover and takes the drop", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="chat-window"><div class="chat-drop-zone" hidden></div></div>',
    );
    const { setUpComposer } = await load();
    setUpComposer();
    const zone = query(".chat-drop-zone");
    drag("dragenter");
    expect(zone.hidden).toBe(false);
    expect(drag("dragover").defaultPrevented).toBe(true);
    drag("dragleave");
    expect(zone.hidden).toBe(true);
    drag("dragenter");
    expect(drag("drop").defaultPrevented).toBe(true);
    expect(zone.hidden).toBe(true);
    await flush();
    expect(byId("image-previews").querySelectorAll("img")).toHaveLength(1);
    expect(byId("composer").hasAttribute("data-has-images")).toBe(true);
  });

  it("takes dropped non-image files and enables send without text", async () => {
    const { submits } = page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="chat-window"><div class="chat-drop-zone" hidden></div></div>',
    );
    const { setUpComposer } = await load();
    setUpComposer();
    const file = new File(["opaque bytes"], "notes.pdf", {
      type: "application/pdf",
    });
    expect(drag("drop", true, file).defaultPrevented).toBe(true);
    await flush();
    expect(field("#image-input").files?.[0]).toBe(file);
    expect(byId("image-previews").textContent).toContain("notes.pdf");
    expect(byId("image-previews").querySelector("img")).toBeNull();
    expect(primary().disabled).toBe(false);
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
  });

  it("ignores a drag that carries no files", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="chat-window"><div class="chat-drop-zone" hidden></div></div>',
    );
    const { setUpComposer } = await load();
    setUpComposer();
    drag("dragenter", false);
    expect(query(".chat-drop-zone").hidden).toBe(true);
  });
});

describe("the extension shelf", () => {
  const SHELF =
    '<div id="shelf" class="extension-status-shelf has-widgets has-status">' +
    '<div class="extension-widget-panels" hidden>' +
    '<section id="widget-panel-0" class="extension-widget-panel" hidden>a</section>' +
    '<section id="widget-panel-1" class="extension-widget-panel" hidden>b</section>' +
    "</div>" +
    '<button type="button" class="extension-widget-trigger" data-widget="a" aria-controls="widget-panel-0" aria-expanded="false">a</button>' +
    '<button type="button" class="extension-widget-trigger" data-widget="b" aria-controls="widget-panel-1" aria-expanded="false">b</button>' +
    '<div class="extension-status-line"><span class="extension-status-text">Linting <b>3</b></span></div>' +
    "</div>";

  it("offers the processes dialog in the menu a phone has, through the shelf's button", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="shelf" class="extension-status-shelf has-status"><div class="extension-status-line">' +
        '<button type="button" id="processes-open" aria-label="Background processes: 2 procs">2 procs</button>' +
        "</div></div>",
    );
    const { setUpComposer } = await load();
    setUpComposer();
    const item = byId("composer-processes");
    expect(item.hidden).toBe(false);
    expect(item.textContent).toBe("Background processes: 2 procs");
    // The count is the button, so there is no status text to copy.
    expect(byId("composer-status-section").hidden).toBe(true);
    const opened = vi.fn();
    byId("processes-open").addEventListener("click", opened);
    byId("composer-controls").showPopover();
    click(item);
    expect(opened).toHaveBeenCalledOnce();
    expect(document.querySelector(":popover-open")).toBeNull();
    // The stream takes the button away with the last process.
    byId("shelf").innerHTML = "";
    htmxEvent(byId("shelf"), "htmx:after:settle");
    expect(item.hidden).toBe(true);
  });

  it("opens one widget panel at a time and keeps it across re-renders", async () => {
    page();
    document.body.insertAdjacentHTML("beforeend", SHELF);
    const { setUpComposer } = await load();
    setUpComposer();
    expect(byId("composer-status-section").hidden).toBe(false);
    expect(byId("shelf-mobile").innerHTML).toBe("Linting <b>3</b>");
    click(query('[data-widget="a"]'));
    expect(byId("widget-panel-0").hidden).toBe(false);
    expect(query(".extension-widget-panels").hidden).toBe(false);
    click(query('[data-widget="b"]'));
    expect(byId("widget-panel-0").hidden).toBe(true);
    expect(byId("widget-panel-1").hidden).toBe(false);
    // The stream re-renders the strip with every panel closed.
    byId("shelf").outerHTML = SHELF;
    htmxEvent(document.body, "htmx:after:settle");
    expect(byId("widget-panel-1").hidden).toBe(false);
    expect(query('[data-widget="b"]').getAttribute("aria-expanded")).toBe(
      "true",
    );
    click(query('[data-widget="b"]'));
    expect(byId("widget-panel-1").hidden).toBe(true);
    expect(query(".extension-widget-panels").hidden).toBe(true);
  });

  it("follows each session's default panel until the reader picks one there", async () => {
    // A session page, with the panel the server opened for it.
    const session = (id: string, open: string) => {
      const main = document.createElement("main");
      main.dataset["sessionId"] = id;
      main.innerHTML = SHELF;
      main
        .querySelector(`[data-widget="${open}"]`)
        ?.setAttribute("aria-expanded", "true");
      return main.outerHTML;
    };
    const navigate = (id: string, open: string) => {
      query("main").outerHTML = session(id, open);
      htmxEvent(query("main"), "htmx:after:settle");
    };
    mount(session("s1", "a"));
    const { setUpComposer } = await load();
    setUpComposer();
    expect(byId("widget-panel-0").hidden).toBe(false);
    click(query('[data-widget="a"]'));
    expect(query(".extension-widget-panels").hidden).toBe(true);
    navigate("s2", "b");
    expect(byId("widget-panel-0").hidden).toBe(true);
    expect(byId("widget-panel-1").hidden).toBe(false);
    expect(query('[data-widget="b"]').getAttribute("aria-expanded")).toBe(
      "true",
    );
    // Back in the first session, its reader's choice still stands.
    navigate("s1", "a");
    expect(query(".extension-widget-panels").hidden).toBe(true);
    expect(query('[data-widget="a"]').getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("adopts the panel the server opened", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      SHELF.replace('data-widget="a"', 'data-widget="a" aria-expanded="true"'),
    );
    const { setUpComposer } = await load();
    setUpComposer();
    expect(byId("widget-panel-0").hidden).toBe(false);
    click(query('[data-widget="a"]'));
    expect(byId("widget-panel-0").hidden).toBe(true);
  });
});
