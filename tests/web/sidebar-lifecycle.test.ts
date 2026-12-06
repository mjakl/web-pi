import { expect, it, onTestFinished, vi } from "vitest";
import type {
  HTMLButtonElement,
  HTMLElement,
  HTMLFormElement,
} from "happy-dom";
import { createFakeWorld, userEntry } from "@adapters/fake";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import { htmxBrowser } from "#/web/htmx4-browser";
import { required } from "#/web/helpers";

async function fixture() {
  const world = createFakeWorld({
    sessions: ["newer-stopped", "first", "middle", "last", "older-stopped"].map(
      (id, index) => ({
        summary: {
          id,
          cwd: `/${id}`,
          name: id,
          createdAt: `2026-09-0${String(6 - index)}T00:00:00.000Z`,
          modifiedAt: `2026-09-0${String(6 - index)}T00:00:00.000Z`,
          fileSize: 0,
        },
        entries: [],
      }),
    ),
    script: () => [{ dialog: { method: "confirm", title: "Continue?" } }],
  });
  const workspace = createWorkspace(world);
  for (const id of ["first", "middle", "last"]) await workspace.activate(id);
  const app = createWebApp({
    workspace,
    defaultCwd: "/default",
    staticRoot: "static",
  });
  const browser = await htmxBrowser(
    await (await app.request("/sessions/first")).text(),
    (request) => app.request(request),
  );
  await expect
    .poll(() =>
      browser.requests.some(
        (request) => new URL(request.url).pathname === "/events",
      ),
    )
    .toBe(true);
  const order = () =>
    [...browser.document.querySelectorAll("#session-list .session-row")].map(
      (row) => row.getAttribute("data-session-id"),
    );
  expect(order()).toEqual([
    "first",
    "middle",
    "last",
    "newer-stopped",
    "older-stopped",
  ]);
  return { ...browser, workspace, world, app, order };
}

it("keeps the global list and stream across directories while explorer and new-session preference stay independent", async () => {
  const b = await fixture();
  b.document.cookie = "web-pi-cwd=%2Fchosen";
  const nav = b.document.querySelector("#session-nav");
  const stream = b.document.querySelector("#sidebar-events");
  b.document.querySelector<HTMLElement>("#row-middle a")?.click();
  await expect
    .poll(() =>
      b.document.querySelector("main")?.getAttribute("data-session-id"),
    )
    .toBe("middle");
  await expect
    .poll(() =>
      b.document.querySelector("#file-explorer")?.getAttribute("data-cwd"),
    )
    .toBe("/middle");
  expect(b.document.querySelector("#session-nav")).toBe(nav);
  expect(b.document.querySelector("#sidebar-events")).toBe(stream);
  expect(b.document.querySelector("#project-select")).toBeNull();
  expect(b.document.cookie).toContain("web-pi-cwd=%2Fchosen");
  expect(
    b.document.querySelector("#file-explorer")?.getAttribute("hx-get"),
  ).toBe("/files/explorer?session=middle");

  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await expect.poll(() => b.window.location.pathname).toBe("/new");
  expect(b.document.querySelector("main")?.getAttribute("data-cwd")).toBe(
    "/chosen",
  );
  expect(
    b.document.querySelector("#project-select")?.getAttribute("data-cwd"),
  ).toBe("/chosen");
  expect(b.document.querySelector("#session-nav")).toBe(nav);
  expect(b.document.querySelector("#sidebar-events")).toBe(stream);
  expect(b.world.runtime.live()).toHaveLength(3);
  await expect
    .poll(
      () =>
        b.document
          .querySelector("#session-region")
          ?.classList.contains("htmx-added") === false,
    )
    .toBe(true);
  b.window.eval(
    `document.querySelector('#composer-text').value='first message';document.querySelector('#composer-text').dispatchEvent(new Event('input',{bubbles:true}))`,
  );
  b.document.querySelector<HTMLFormElement>("#composer")?.requestSubmit();
  await expect
    .poll(() =>
      b.document.querySelector("main")?.getAttribute("data-session-id"),
    )
    .toBe("new-1");
  expect((await b.workspace.row("new-1"))?.summary.cwd).toBe("/chosen");
  expect(b.document.querySelector("#project-select")).toBeNull();
  // An existing session's form cannot move it, even if a caller supplies cwd.
  await b.app.request("/sessions/middle/prompt", {
    method: "POST",
    body: new URLSearchParams({ cwd: "/wrong", text: "stay here" }),
  });
  expect((await b.workspace.row("middle"))?.summary.cwd).toBe("/middle");
});

it("reorders already-live sessions on recorded input in another directory, not on abort", async () => {
  const b = await fixture();
  const main = b.document.querySelector("main");
  await b.workspace.send("last", "wait for confirmation");
  await expect.poll(() => b.order()[0]).toBe("last");
  expect(
    b.document
      .querySelector("#row-last .session-indicator")
      ?.getAttribute("data-status"),
  ).toBe("Agent running…");
  await b.workspace.abort("last");
  await expect
    .poll(() =>
      b.document
        .querySelector("#row-last .session-indicator")
        ?.getAttribute("data-status"),
    )
    .toBe("Session active");
  expect(b.document.querySelector("main")).toBe(main);
  expect(b.order()).toEqual([
    "last",
    "first",
    "middle",
    "newer-stopped",
    "older-stopped",
  ]);
});

it("refreshes order on branch navigation without a lifecycle transition or reconnect", async () => {
  const b = await fixture();
  const stream = b.document.querySelector("#sidebar-events");
  const stored = b.world.store.get("last");
  if (!stored) throw new Error("Missing last session");
  stored.entries.push(
    {
      ...userEntry("old-user", null, "old"),
      timestamp: "2026-01-01T00:00:00.000Z",
    },
    {
      ...userEntry("new-user", "old-user", "new"),
      timestamp: "2026-12-01T00:00:00.000Z",
    },
  );
  await b.world.runtime.get("last")?.navigateTree("new-user");
  await expect.poll(() => b.order()[0]).toBe("last");
  await b.world.runtime.get("last")?.navigateTree("old-user");
  await expect
    .poll(() => b.order().slice(0, 3))
    .toEqual(["first", "middle", "last"]);
  expect(b.document.querySelector("#sidebar-events")).toBe(stream);
});

it.each(["row action", "runtime stop"])(
  "moves a stopped session below all directories' live sessions after %s",
  async (source) => {
    const b = await fixture();
    if (source === "row action") {
      const stop = b.document.querySelector<HTMLButtonElement>(
        '#row-middle button[hx-post="/sessions/middle/stop"]',
      );
      if (!stop) throw new Error("missing stop action");
      stop.click();
    } else await b.workspace.stop("middle");
    await expect
      .poll(b.order)
      .toEqual(["first", "last", "newer-stopped", "middle", "older-stopped"]);
    expect(b.world.runtime.get("middle")).toBeUndefined();
    expect(
      b.document.querySelector("main")?.getAttribute("data-session-id"),
    ).toBe("first");
  },
);

it("automatically refreshes the global list without changing the blank draft or selected directory", async () => {
  const b = await fixture();
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await expect.poll(() => b.window.location.pathname).toBe("/new");
  const main = b.document.querySelector("main");
  const picker = b.document.querySelector("#project-select");
  const nav = b.document.querySelector("#session-nav");
  const row = b.document.querySelector("#row-first");
  const stream = b.document.querySelector("#sidebar-events");
  b.window.eval(
    `document.querySelector('#composer-text').value='keep draft';document.querySelector('#composer-text').dispatchEvent(new Event('input',{bubbles:true}))`,
  );
  b.window.eval("window.dispatchEvent(new Event('focus'))");
  await expect
    .poll(() => b.document.querySelector("#row-first") !== row)
    .toBe(true);
  expect(b.document.querySelector("#session-nav")).toBe(nav);
  expect(b.document.querySelector("#sidebar-events")).toBe(stream);
  await b.workspace.activate("older-stopped");
  await expect
    .poll(
      () =>
        b.order().indexOf("older-stopped") < b.order().indexOf("newer-stopped"),
    )
    .toBe(true);
  expect(b.document.querySelector("main")).toBe(main);
  expect(b.document.querySelector("#project-select")).toBe(picker);
  expect(b.window.eval(`document.querySelector('#composer-text').value`)).toBe(
    "keep draft",
  );
  expect(
    b.document.querySelector("#sidebar-events")?.getAttribute("hx-sse:connect"),
  ).toBe("/events?starred=0");
});

/** A fresh app's sidebar stream, read frame by frame. */
async function sidebarStream() {
  const world = createFakeWorld({
    delayMs: 1,
    sessions: [
      {
        summary: {
          id: "s1",
          cwd: "/s1",
          name: "s1",
          createdAt: "2026-09-01T00:00:00.000Z",
          modifiedAt: "2026-09-01T00:00:00.000Z",
          fileSize: 0,
        },
        entries: [],
      },
    ],
  });
  const workspace = createWorkspace(world);
  const subscribe = vi.spyOn(workspace, "subscribeSessions");
  const app = createWebApp({
    workspace,
    defaultCwd: "/",
    staticRoot: "static",
  });
  const reader = required((await app.request("/events")).body).getReader();
  onTestFinished(() => reader.cancel());
  const decoder = new TextDecoder();
  let received = "";
  /** Every complete frame: "list" for a render, else the event and its data. */
  const frames = () =>
    received
      .split("\n\n")
      .slice(0, -1)
      .map((frame) => {
        const name = /^event: (\w+)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        return name === undefined ? "list" : `${name} ${String(data)}`;
      });
  const until = async (done: () => boolean) => {
    while (!done()) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Event stream ended");
      received += decoder.decode(chunk.value, { stream: true });
    }
  };
  await until(() => frames().length === 1);
  expect(frames()).toEqual(["unread {}"]);
  received = "";
  return { workspace, subscribe, frames, until };
}

it("sends finished for every turn and completed only for a completed run", async () => {
  const { workspace, frames, until } = await sidebarStream();
  const named = () =>
    frames().filter(
      (frame) =>
        frame.startsWith("finished ") || frame.startsWith("completed "),
    );
  await workspace.send("s1", "hello");
  await until(() => named().length === 2);
  await workspace.runBash("s1", "ls", false);
  await until(() => named().length === 3);
  await workspace.send("s1", "again");
  await until(() => named().length === 5);
  expect(named()).toEqual([
    'finished {"id":"s1"}',
    'completed {"id":"s1"}',
    // The shell command finished the turn but completed no run.
    'finished {"id":"s1"}',
    'finished {"id":"s1"}',
    'completed {"id":"s1"}',
  ]);
});

it("renders the list once for a burst of lifecycle events and still names each", async () => {
  const { subscribe, frames, until } = await sidebarStream();
  await expect.poll(() => subscribe.mock.calls.length).toBe(1);
  const announce = required(subscribe.mock.calls[0])[0];
  for (const [type, sessionId] of [
    ["started", "s1"],
    ["finished", "s1"],
    ["completed", "s1"],
    ["opened", "s2"],
    ["finished", "s2"],
  ] as const)
    announce({ type, sessionId });
  await until(() => frames().length === 4);
  expect(frames()).toEqual([
    "list",
    'finished {"id":"s1"}',
    'completed {"id":"s1"}',
    'finished {"id":"s2"}',
  ]);
  // A render that has started may have read the store already: the next
  // event gets one of its own.
  announce({ type: "stopped", sessionId: "s1" });
  await until(() => frames().length === 5);
  expect(frames().at(-1)).toBe("list");
});
