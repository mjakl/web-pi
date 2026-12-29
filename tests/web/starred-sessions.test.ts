import { assistantEntry, userEntry } from "@adapters/fake/index";
import { expect, it, vi } from "vitest";
import { storedSession, testApp } from "#/web/fixtures/test-app";
import { parseHtml } from "#/web/helpers";
import { htmxBrowser } from "#/web/htmx4-browser";

const headers = { "X-Web-Pi-Starred": "true" };

it("keeps the toggle, navigation, automatic refresh and lifecycle stream in the same mode", async () => {
  const { app, world, workspace } = testApp();
  world.store.set("plain", storedSession({ id: "plain" }));
  await world.sessions.setStar("s1", "a1", true);
  const browser = await htmxBrowser(
    await (await app.request("/sessions/s1")).text(),
    (request) => app.request(request),
  );
  const button = () => browser.document.querySelector("#starred-filter");
  const row = (id: string) => browser.document.querySelector(`#row-${id}`);
  const main = browser.document.querySelector("main");
  const owner = browser.document.querySelector("#sidebar-events");
  expect(button()?.nextElementSibling?.getAttribute("aria-label")).toBe(
    "New session",
  );
  browser.window.eval("document.querySelector('#starred-filter').click()");
  await expect.poll(() => button()?.getAttribute("aria-pressed")).toBe("true");
  await expect.poll(() => row("plain")).toBeNull();
  expect(row("s1")).not.toBeNull();
  expect(browser.document.querySelector("main")).toBe(main);
  expect(browser.document.querySelector("#sidebar-events")).toBe(owner);
  // The current tab's state wins even if another tab changed the cookie.
  browser.window.document.cookie = "web-pi-starred=false; path=/";
  const rowsRequests = () =>
    browser.requests.filter(
      (request) => new URL(request.url).pathname === "/sidebar/rows",
    );
  const beforeRefresh = rowsRequests().length;
  browser.window.eval("window.dispatchEvent(new Event('focus'))");
  await expect.poll(() => rowsRequests().length).toBeGreaterThan(beforeRefresh);
  await expect
    .poll(() =>
      browser.requests.some(
        (request) =>
          new URL(request.url).pathname === "/sidebar/rows" &&
          request.headers.get("X-Web-Pi-Starred") === "true",
      ),
    )
    .toBe(true);
  expect(button()?.getAttribute("aria-pressed")).toBe("true");
  await workspace.activate("plain");
  await workspace.activate("s1");
  await expect.poll(() => row("s1")?.classList.contains("is-live")).toBe(true);
  expect(row("plain")).toBeNull();
  browser.window.eval(
    "document.querySelector('[aria-label=\"Unstar answer\"]').click()",
  );
  await expect.poll(() => row("s1")).toBeNull();
  browser.window.eval(
    "document.querySelector('[aria-label=\"New session\"]').click()",
  );
  await expect
    .poll(() => browser.document.querySelector(".chat-window.is-empty"))
    .not.toBeNull();
  expect(
    browser.document.querySelector("main")?.getAttribute("data-session-id"),
  ).toBeNull();
  expect(button()?.getAttribute("aria-pressed")).toBe("true");
  browser.window.eval("document.querySelector('#starred-filter').click()");
  await expect.poll(() => button()?.getAttribute("aria-pressed")).toBe("false");
  await expect.poll(() => row("plain")).not.toBeNull();
  expect(row("s1")).not.toBeNull();
});

it("keeps the open conversation identifiable when filtered out and clears the filter in place", async () => {
  const { app } = testApp();
  const b = await htmxBrowser(
    await (
      await app.request("/sessions/s1", {
        headers: { Cookie: "web-pi-starred=true" },
      })
    ).text(),
    (request) => app.request(request),
  );
  const main = b.document.querySelector("main");
  const filter = () => b.document.querySelector("#starred-filter");
  expect(b.document.querySelector("#row-s1")).toBeNull();
  expect(b.document.querySelector(".shell-session-title")?.textContent).toBe(
    "Stored one",
  );
  expect(b.document.title).toBe("Stored one - one - web-pi");
  expect(filter()?.textContent).toContain("Starred only");
  expect(filter()?.getAttribute("title")).toBe("Show all sessions");
  b.window.eval("document.querySelector('#starred-filter').click()");
  await expect
    .poll(() => b.document.querySelector("#row-s1.is-selected"))
    .not.toBeNull();
  expect(filter()?.getAttribute("aria-pressed")).toBe("false");
  expect(filter()?.textContent).not.toContain("Starred only");
  expect(b.document.querySelector("main")).toBe(main);
});

it("filters before paging, ignores non-answer and legacy stars, and restores the ordinary list", async () => {
  const { app, world } = testApp();
  for (let index = 0; index < 55; index += 1) {
    const id = `plain-${String(index)}`;
    world.store.set(id, storedSession({ id, modifiedAt: "2026-10-01" }));
  }
  const stored = world.store.get("s1");
  if (!stored) throw new Error("Missing fixture");
  stored.entries.push(
    {
      type: "custom",
      id: "legacy",
      parentId: "a1",
      timestamp: "2026-09-02",
      customType: "pi-web:star",
      data: { targetId: "a1", starred: true },
    },
    {
      type: "custom",
      id: "invalid",
      parentId: "legacy",
      timestamp: "2026-09-02",
      customType: "web-pi:star",
      data: { targetId: "u1", starred: true },
    },
  );
  expect(
    await (await app.request("/sidebar/rows", { headers })).text(),
  ).toContain("No sessions with starred answers");
  await world.sessions.setStar("s1", "a1", true);
  const enabled = await app.request("/sidebar?starred=1");
  expect(enabled.headers.get("set-cookie")).toContain("web-pi-starred=true");
  const reloaded = await (
    await app.request("/sessions/s1", {
      headers: { Cookie: "web-pi-starred=true" },
    })
  ).text();
  expect(reloaded).toContain('aria-pressed="true"');
  expect(reloaded).not.toContain('id="row-plain-');
  const filtered = await enabled.text();
  expect(filtered).toContain('id="row-s1"');
  expect(filtered).not.toContain('id="row-plain-');
  expect(filtered).not.toContain("Loading more sessions");
  expect(filtered).toContain('aria-pressed="true"');
  expect(filtered).not.toContain("sidebar-events");
  const ordinary = await (await app.request("/sidebar?starred=0")).text();
  expect(ordinary).toContain('id="row-plain-');
  expect(ordinary).toContain('aria-pressed="false"');
});

it("pages matching sessions rather than taking matches from ordinary pages", async () => {
  const { app, world } = testApp();
  for (let i = 0; i < 53; i += 1) {
    const id = `starred-${String(i)}`;
    world.store.set(id, storedSession({ id, cwd: `/repo/${id}` }));
    await world.sessions.setStar(id, "a1", true);
  }
  const resolve = vi.spyOn(world.projects, "resolve");
  const first = await (await app.request("/sidebar/rows", { headers })).text();
  expect(resolve).toHaveBeenCalledTimes(50);
  expect(parseHtml(first).querySelectorAll(".session-row")).toHaveLength(50);
  expect(first).toContain("after=50");
  expect(first).not.toContain('id="row-s1"');
  const last = await (
    await app.request("/sidebar/rows?after=50", { headers })
  ).text();
  expect(resolve).toHaveBeenCalledTimes(53);
  expect(parseHtml(last).querySelectorAll(".session-row")).toHaveLength(3);
  expect(last).not.toContain("Loading more sessions");
});

it("keeps only matching delegation nodes and does not pin an unstarred selection", async () => {
  const { app, world } = testApp();
  world.store.set(
    "child",
    storedSession({
      id: "child",
      inspectionOnly: true,
      delegation: { parentSessionId: "s1", agent: "coder", handle: "child" },
    }),
  );
  await world.sessions.setStar("child", "a1", true);
  const first = await (
    await app.request("/sidebar/rows", {
      headers: { ...headers, "X-Web-Pi-Session": "s1" },
    })
  ).text();
  expect(first).toContain('id="row-child"');
  expect(first).not.toContain('id="row-s1"');
  await world.sessions.setStar("s1", "a1", true);
  const grouped = await (
    await app.request("/sidebar/rows", { headers })
  ).text();
  expect(grouped).toContain('data-parent-session-id="s1"');
  const children = await (
    await app.request("/sidebar/rows?parent=s1", { headers })
  ).text();
  expect(children).toContain('id="row-child"');
});

it("refreshes the filtered list immediately when an answer is starred, unstarred or cleared", async () => {
  const { app } = testApp();
  for (const starred of [true, false, true]) {
    const response = await app.request("/sessions/s1/star", {
      method: "POST",
      headers,
      body: new URLSearchParams({ entryId: "a1", starred: String(starred) }),
    });
    const html = await response.text();
    expect(html).toContain('hx-target="#session-list"');
    expect(html.includes('id="row-s1"')).toBe(starred);
  }
  const cleared = await (
    await app.request("/sessions/s1/stars/clear", { method: "POST", headers })
  ).text();
  expect(cleared).toContain("No sessions with starred answers");
  expect(cleared).not.toContain('id="row-s1"');
});

it("counts stars across branches and honors the latest unstar", async () => {
  const { app, world } = testApp();
  const stored = world.store.get("s1");
  if (!stored) throw new Error("Missing fixture");
  stored.entries.push(
    userEntry("fork-u", "u1", "Another branch"),
    assistantEntry("fork-a", "fork-u", "Other answer", 100),
  );
  await world.sessions.setStar("s1", "a1", true);
  expect(
    await (await app.request("/sidebar/rows", { headers })).text(),
  ).toContain('id="row-s1"');
  await world.sessions.setStar("s1", "a1", false);
  expect(
    await (await app.request("/sidebar/rows", { headers })).text(),
  ).not.toContain('id="row-s1"');
});

it("does not reconnect or request recovery for an excluded selection, but still follows navigation and lifecycle", async () => {
  const { app, world, workspace } = testApp();
  const b = await htmxBrowser(
    await (await app.request("/sessions/s1")).text(),
    (request) => app.request(request),
    { clock: true },
  );
  const requests = (path: string) =>
    b.requests.filter((r) => new URL(r.url).pathname === path);
  await b.advanceTime(300);
  expect(requests("/sidebar/rows")).toHaveLength(1);
  const scans = vi.spyOn(world.sessions, "discover");
  for (const pressed of ["true", "false", "true"]) {
    b.window.eval("document.querySelector('#starred-filter').click()");
    await b.advanceTime(300);
    expect(
      b.document.querySelector("#starred-filter")?.getAttribute("aria-pressed"),
    ).toBe(pressed);
    expect(b.document.querySelector("#row-s1") === null).toBe(
      pressed === "true",
    );
    expect(requests("/sidebar/rows")).toHaveLength(1);
    expect(requests("/events")).toHaveLength(1);
    expect(scans).toHaveBeenCalledOnce();
    scans.mockClear();
  }
  // Ordinary filtered star responses already include the complete list.
  for (const starred of [true, false]) {
    b.window.eval("document.querySelector('.answer-star-toggle').click()");
    await b.advanceTime(300);
    expect(!!b.document.querySelector("#row-s1.is-selected")).toBe(starred);
    expect(requests("/sidebar/rows")).toHaveLength(1);
    expect(scans).toHaveBeenCalledOnce();
    scans.mockClear();
  }
  world.store.set("external", storedSession({ id: "external" }));
  await world.sessions.setStar("external", "a1", true);
  b.window.eval(
    "void htmx.ajax('GET','/sessions/external',{source:'#session-region', target:'#session-region', swap:'outerHTML'})",
  );
  await b.advanceTime(300);
  expect(b.document.querySelector("#row-external.is-selected")).not.toBeNull();
  expect(requests("/sidebar/rows")).toHaveLength(2);
  await workspace.activate("external");
  await b.advanceTime(300);
  expect(b.document.querySelector("#row-external.is-live")).not.toBeNull();
  expect(requests("/sidebar/rows")).toHaveLength(3);
  expect(
    requests("/sidebar/rows").at(-1)?.headers.get("X-Web-Pi-Starred"),
  ).toBe("true");
});

it("delivers lifecycle changes during a toggle under the winning filter", async () => {
  const { app, world, workspace } = testApp();
  const release = Promise.withResolvers<undefined>();
  const b = await htmxBrowser(
    await (await app.request("/sessions/s1")).text(),
    async (request) => {
      const response = await app.request(request);
      if (new URL(request.url).pathname === "/sidebar") await release.promise;
      return response;
    },
    { clock: true },
  );
  await b.advanceTime(300);
  b.window.eval("document.querySelector('#starred-filter').click()");
  await b.advanceTime(100);
  world.store.set("new", storedSession({ id: "new" }));
  await world.sessions.setStar("new", "a1", true);
  await workspace.activate("new");
  await b.advanceTime(100);
  release.resolve(undefined);
  await b.advanceTime(300);
  expect(b.document.querySelector("#row-new.is-live")).not.toBeNull();
  expect(b.document.querySelector("#row-s1")).toBeNull();
  const refreshes = b.requests.filter(
    (r) => new URL(r.url).pathname === "/sidebar/rows",
  );
  expect(refreshes.map((r) => r.headers.get("X-Web-Pi-Starred"))).toEqual([
    "false",
    "true",
  ]);
});

it.each([
  { held: "toggle", change: "star", filtered: false },
  { held: "toggle", change: "clear", filtered: false },
  { held: "mutation", change: "unstar", filtered: true },
  { held: "mutation", change: "star", filtered: false },
  { held: "mutation", change: "clear", filtered: true },
  { held: "refresh", change: "star", filtered: false },
  { held: "refresh", change: "unstar", filtered: true },
  { held: "refresh", change: "clear", filtered: true },
])(
  "reconciles $change across a delayed $held response (filtered: $filtered)",
  async ({ held, change, filtered }) => {
    const { app, world } = testApp();
    world.store.set("plain", storedSession({ id: "plain" }));
    if (change !== "star") await world.sessions.setStar("s1", "a1", true);
    const release = Promise.withResolvers<undefined>();
    let delay = "";
    const b = await htmxBrowser(
      await (
        await app.request("/sessions/s1", { headers: filtered ? headers : {} })
      ).text(),
      async (request) => {
        const response = await app.request(request);
        if (new URL(request.url).pathname === delay) {
          delay = "";
          await release.promise;
        }
        return response;
      },
      { clock: true },
    );
    await b.advanceTime(300);
    const rows = () =>
      b.requests.filter((r) => new URL(r.url).pathname === "/sidebar/rows");
    const before = rows().length;
    const mutate = () => {
      b.window.eval(
        change === "clear"
          ? `document.querySelector('[hx-post="/sessions/s1/stars/clear"]').click()`
          : `document.querySelector('.answer-star-toggle').click()`,
      );
    };
    const toggle = () => {
      b.window.eval("document.querySelector('#starred-filter').click()");
    };
    if (held === "mutation") {
      delay =
        change === "clear" ? "/sessions/s1/stars/clear" : "/sessions/s1/star";
      mutate();
    } else if (held === "toggle") {
      delay = "/sidebar";
      toggle();
    } else {
      delay = "/sidebar/rows";
      b.window.eval("window.dispatchEvent(new Event('focus'))");
    }
    await b.advanceTime(300);
    expect(delay).toBe("");
    if (held === "mutation") toggle();
    else mutate();
    await b.advanceTime(300);
    release.resolve(undefined);
    await b.advanceTime(300);
    const winning = held === "refresh" ? filtered : !filtered;
    const starred = change === "star";
    expect(
      b.document.querySelector("#starred-filter")?.getAttribute("aria-pressed"),
    ).toBe(String(winning));
    if (change !== "clear")
      expect(
        b.document
          .querySelector(".answer-star-toggle")
          ?.getAttribute("aria-pressed"),
      ).toBe(String(starred));
    expect(!!b.document.querySelector("#row-plain")).toBe(!winning);
    expect(!!b.document.querySelector("#row-s1.is-selected")).toBe(
      !winning || starred,
    );
    expect(!!b.document.querySelector("#row-s1 .session-star-count")).toBe(
      starred,
    );
    expect(rows()).toHaveLength(before + (held === "refresh" ? 2 : 1));
    expect(rows().at(-1)?.headers.get("X-Web-Pi-Starred")).toBe(
      String(winning),
    );
  },
);

it("keeps a failed clear visible when the toggle has removed its source, without retrying", async () => {
  const { app, world, workspace } = testApp();
  await world.sessions.setStar("s1", "a1", true);
  vi.spyOn(workspace, "clearStars").mockRejectedValue(
    new Error("Cannot clear stars"),
  );
  const release = Promise.withResolvers<undefined>();
  const b = await htmxBrowser(
    await (await app.request("/sessions/s1")).text(),
    async (request) => {
      const response = await app.request(request);
      if (new URL(request.url).pathname.endsWith("/stars/clear"))
        await release.promise;
      return response;
    },
    { clock: true },
  );
  await b.advanceTime(300);
  b.window.eval(
    `document.querySelector('[hx-post="/sessions/s1/stars/clear"]').click()`,
  );
  await b.advanceTime(100);
  b.window.eval("document.querySelector('#starred-filter').click()");
  await b.advanceTime(300);
  release.resolve(undefined);
  await b.advanceTime(300);
  expect(b.document.querySelector("#toasts")?.textContent).toContain(
    "Cannot clear stars",
  );
  expect(
    b.document.querySelector("#row-s1 .session-star-count"),
  ).not.toBeNull();
  expect(
    b.requests.filter((r) => new URL(r.url).pathname === "/sidebar/rows"),
  ).toHaveLength(1);
});
