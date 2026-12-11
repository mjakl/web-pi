import { CommandMenu } from "@web/views/Composer";
import { describe, expect, it, vi } from "vitest";
import {
  area,
  byId,
  flush,
  keydown,
  mockFetch,
  mount,
  query,
  render,
  text,
} from "./helpers.ts";

async function setup() {
  mount(
    '<form id="composer" data-session-id="s1">' +
      '<textarea id="composer-text"></textarea>' +
      '<div id="slash-menu" hidden></div></form>',
  );
  const fetch = mockFetch(() =>
    text(
      render(
        CommandMenu({
          commands: [
            { name: "find", source: "extension", description: "Find" },
          ],
          query: "fi",
        }),
      ),
    ),
  );
  const { menuEndpoints } = await import("@web/client/editor");
  const { setUpSlashMenu } = await import("@web/client/slash-menu");
  const form = byId("composer");
  if (!(form instanceof HTMLFormElement)) throw new Error("no composer form");
  return { menu: setUpSlashMenu(menuEndpoints(form)), fetch };
}

function draft(value: string, caret = value.length): void {
  area().value = value;
  area().setSelectionRange(caret, caret);
}

async function open(
  menu: Awaited<ReturnType<typeof setup>>["menu"],
): Promise<void> {
  menu.refresh();
  await vi.advanceTimersByTimeAsync(80);
  await flush();
}

describe("slash command completion", () => {
  it.each(["debounce", "request"])(
    "keeps Escape dismissal through a pending %s and allows a new query",
    async (phase) => {
      const { menu, fetch } = await setup();
      draft("/fi");
      await open(menu);
      const pending = Promise.withResolvers<Response>();
      fetch.mockImplementation(() => pending.promise);
      draft("/find");
      menu.refresh();
      if (phase === "request") await vi.advanceTimersByTimeAsync(80);
      expect(menu.handleKey(keydown(area(), "Escape"), true)).toBe(true);
      await vi.advanceTimersByTimeAsync(80);
      expect(fetch).toHaveBeenCalledTimes(phase === "request" ? 2 : 1);
      pending.resolve(
        text('<button data-index="0" data-command="find">Find</button>'),
      );
      await flush();
      expect(byId("slash-menu").hidden).toBe(true);
      if (phase === "request")
        expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      expect(menu.handleKey(keydown(area(), "Tab"), true)).toBe(false);
      fetch.mockImplementation(() =>
        Promise.resolve(
          text('<button data-index="0" data-command="find">Find</button>'),
        ),
      );
      draft("/find-s");
      await open(menu);
      expect(byId("slash-menu").hidden).toBe(false);
    },
  );

  it("inserts one trailing space for an unfinished command with no arguments", async () => {
    const { menu } = await setup();
    draft("/fi");
    await open(menu);
    expect(menu.handleKey(keydown(area(), "Enter"), true)).toBe(true);
    expect(area().value).toBe("/find ");
  });

  it("applies a mouse pick to the command", async () => {
    const { menu } = await setup();
    draft("/fi");
    await open(menu);
    query('[data-command="find"]').dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    expect(area().value).toBe("/find ");
  });

  it("does not complete an inline skill or query unrelated commands with arguments", async () => {
    const { menu, fetch } = await setup();
    draft("/skill:find-older explain the issue", "/skill:fi".length);
    await open(menu);
    draft("ask /skill:fi");
    await open(menu);
    draft("/name Bob", "/na".length);
    await open(menu);
    expect(fetch).not.toHaveBeenCalled();
    expect(byId("slash-menu").hidden).toBe(true);
  });

  it.each([
    ["an error page", () => text("Internal Server Error", 500)],
    ["an empty answer", () => text("")],
  ])("keeps the menu closed for %s", async (_, answer) => {
    const { menu, fetch } = await setup();
    fetch.mockImplementation(() => Promise.resolve(answer()));
    draft("/fi");
    await open(menu);
    expect(fetch).toHaveBeenCalledOnce();
    expect(byId("slash-menu").hidden).toBe(true);
    expect(byId("slash-menu").textContent).toBe("");
  });

  it.each([
    [
      "an error page",
      () => Promise.resolve(text("Internal Server Error", 500)),
    ],
    ["an empty answer", () => Promise.resolve(text(""))],
    [
      "a failed request",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
  ])("closes an open menu for %s to the next query", async (_, answer) => {
    const { menu, fetch } = await setup();
    draft("/fi");
    await open(menu);
    expect(byId("slash-menu").hidden).toBe(false);
    fetch.mockImplementation(answer);
    draft("/fix");
    await open(menu);
    expect(byId("slash-menu").hidden).toBe(true);
    // Enter no longer completes the earlier query's command.
    expect(menu.handleKey(keydown(area(), "Enter"), true)).toBe(false);
    expect(area().value).toBe("/fix");
  });

  it("drops a lookup when arguments are added before its reply", async () => {
    let reply: ((value: Response) => void) | undefined;
    const { menu, fetch } = await setup();
    fetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const value = "/fi explain";
    draft("/fi");
    menu.refresh();
    vi.advanceTimersByTime(80);
    draft(value);
    reply?.(text('<button data-index="0" data-command="find">Find</button>'));
    await flush();
    expect(byId("slash-menu").hidden).toBe(true);
  });
});
