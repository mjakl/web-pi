import { describe, expect, it, vi } from "vitest";
import { htmxEvent, mount } from "./helpers.ts";

// What every htmx request tells the server about the page it came from.

describe("request context", () => {
  it("names the session on screen, or none, whatever the URL says", async () => {
    mount('<main data-session-id="s2" data-cwd="/repo"></main>');
    const { setUpNavigation } = await import("@web/client/navigation");
    setUpNavigation();
    const headers: Record<string, string> = {};
    htmxEvent(document.body, "htmx:config:request", {
      ctx: { request: { action: "/sidebar/rows?after=50", headers } },
    });
    expect(headers["X-Web-Pi-Session"]).toBe("s2");
    document.querySelector("main")?.setAttribute("data-session-id", "");
    htmxEvent(document.body, "htmx:config:request", {
      ctx: { request: { action: "/sidebar/rows?after=50", headers } },
    });
    expect(headers["X-Web-Pi-Session"]).toBe("");
  });

  it("sends the folder on screen as ASCII, whatever it is called", async () => {
    const cwd = "/home/me/Проекты/日本 zażółć 🦉";
    mount(`<main data-session-id="" data-cwd="${cwd}"></main>`);
    const { setUpNavigation } = await import("@web/client/navigation");
    setUpNavigation();
    const headers: Record<string, string> = {};
    htmxEvent(document.body, "htmx:config:request", {
      ctx: { request: { action: "/sidebar/projects", headers } },
    });
    // A browser refuses a header value with characters above U+00FF.
    expect(headers["X-Web-Pi-Cwd"]).toMatch(/^[\x20-\x7e]*$/);
    expect(decodeURIComponent(headers["X-Web-Pi-Cwd"] ?? "")).toBe(cwd);
  });
});

it("does not lock or enqueue a restore for a fragment-only Navigation API traversal", async () => {
  const navigation = new EventTarget();
  vi.stubGlobal("navigation", navigation);
  mount(
    '<div id="session-region"><main data-session-id="s1"><div class="chat-window"></div></main></div>',
  );
  const { setUpNavigation } = await import("@web/client/navigation");
  setUpNavigation();
  for (const hashChange of [true, false]) {
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), {
        navigationType: "traverse",
        hashChange,
        canIntercept: true,
      }),
    );
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { htmx: true } }),
    );
    expect(document.querySelector(".chat-window")?.hasAttribute("inert")).toBe(
      !hashChange,
    );
  }
  const restore = new Event("htmx:before:history:restore", {
    cancelable: true,
  });
  document.dispatchEvent(restore);
  expect(restore.defaultPrevented).toBe(false);
});
