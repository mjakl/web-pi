import {
  assistantEntry,
  createFakeWorld,
  userEntry,
} from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { HTMLDetailsElement, HTMLElement } from "happy-dom";
import { expect, it, onTestFinished, vi } from "vitest";
import { nextEvent, required } from "#/web/helpers";
import { htmxBrowser } from "#/web/htmx4-browser";
import { disconnectable } from "#/web/fixtures/disconnect";

function result(
  id: string,
  parentId: string,
  call: string,
  text: string,
): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-09-01T00:00:00.000Z",
    message: {
      role: "toolResult",
      toolCallId: call,
      toolName: "read",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 0,
    },
  };
}
function tool(id: string, parent: string, call: string) {
  const entry = assistantEntry(id, parent, "", 100);
  if (entry.type === "message" && entry.message.role === "assistant") {
    entry.message.content = [
      { type: "thinking", thinking: `Reasoning for ${id}` },
      {
        type: "toolCall",
        id: call,
        name: "read",
        arguments: { path: "README.md" },
      },
    ];
  }
  return entry;
}
function fixture(child: boolean, entries: SessionEntry[]) {
  const id = child ? "subagent.abc123" : "saved-main";
  const world = createFakeWorld({
    sessions: [
      {
        summary: {
          id,
          cwd: "/repo",
          createdAt: "2026-09-01T00:00:00.000Z",
          modifiedAt: "2026-09-01T00:00:00.000Z",
          fileSize: 100,
        },
        entries,
      },
    ],
  });
  const open = vi.spyOn(world.runtime, "open");
  const models = vi.spyOn(world.models, "list");
  const workspace = createWorkspace(world);
  // Registered before any page, so pages close before the runtime stops.
  if (!child)
    onTestFinished(async () => {
      await world.runtime.get(id)?.stop();
    });
  const app = createWebApp({
    workspace,
    staticRoot: "/nonexistent",
    defaultCwd: "/repo",
  });
  return {
    id,
    world,
    workspace,
    app,
    open,
    models,
    stored: required(world.store.get(id)),
  };
}

it("keeps a distant rail window while reconciling just the contiguous saved tail", async () => {
  const entries = Array.from({ length: 160 }, (_, i) =>
    userEntry(
      `u${String(i)}`,
      i === 0 ? null : `u${String(i - 1)}`,
      `question ${String(i)}`,
    ),
  );
  const f = fixture(false, entries);
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}`)).text(),
    (request) => f.app.request(request),
    { clock: true },
  );
  const { document, window } = browser;
  const sentinel = required(document.querySelector(".load-earlier"));
  const url = `${required(sentinel.getAttribute("hx-get"))}&around=u20`;
  await window.eval(
    `htmx.ajax('GET', ${JSON.stringify(url)}, {target:'.load-earlier', swap:'outerHTML'})`,
  );
  const mark = required(document.querySelector("#entry-u20"));
  f.stored.entries.push(assistantEntry("answer", "u159", "New answer", 100));
  const refreshed = nextEvent(
    required(document.querySelector("#log")),
    "web-pi:saved-after",
  );
  await browser.advanceTime(2000);
  await refreshed;
  expect(document.querySelector("#entry-answer")).not.toBeNull();
  expect(document.querySelector("#entry-u20")).toBe(mark);
  expect(document.querySelector("#entry-u80")).toBeNull();
  expect(document.querySelectorAll(".history-gap")).toHaveLength(1);
  expect(
    browser.requests.some((request) => request.url.includes("through=u110")),
  ).toBe(true);
});

it("resolves deferred results by entry even when a provider reuses a call ID", async () => {
  const f = fixture(false, [
    userEntry("u", null, "Read twice"),
    tool("first", "u", "same"),
    result("one", "first", "same", "First output"),
    tool("other", "one", "different"),
    result("two", "other", "different", "Unrelated"),
    tool("last", "two", "same"),
    result("three", "last", "same", "Last output"),
  ]);
  const get = (entry: string) =>
    f.app.request(`/sessions/${f.id}/entries/${entry}/tool-result/same`);
  expect(await (await get("one")).text()).toContain("First output");
  expect(await (await get("last")).text()).toContain("Last output");
  expect((await get("two")).status).toBe(404);
});

it("ships result headers for web views and fetches the complete body on disclosure", async () => {
  const f = fixture(false, [
    userEntry("u", null, "Read"),
    tool("call", "u", "read-one"),
    result("output", "call", "read-one", "Large body"),
  ]);
  const view = vi.spyOn(f.workspace, "viewSession");
  const html = await (await f.app.request(`/sessions/${f.id}`)).text();
  const sent = await f.workspace.viewSession(...required(view.mock.calls[0]));
  expect(sent?.items[1]).toMatchObject({
    blocks: [{}, { call: { result: { entryId: "output", text: "" } } }],
  });
  const url = `/sessions/${f.id}/entries/output/tool-result/read-one`;
  expect(html).toContain(url);
  expect(await (await f.app.request(url)).text()).toContain("Large body");
  expect((await f.workspace.viewSession(f.id))?.items[1]).toMatchObject({
    blocks: [{}, { call: { result: { text: "Large body" } } }],
  });
});

it("propagates the saved content cursor through page metadata and HTTP observation", async () => {
  const f = fixture(false, [
    userEntry("u1", null, "Saved question"),
    tool("a1", "u1", "read-one"),
    result("saved-result", "a1", "read-one", "Saved output"),
    {
      type: "session_info",
      id: "metadata",
      parentId: "saved-result",
      timestamp: "2026-09-01T00:00:00.000Z",
      name: "Saved name",
    },
  ]);
  const markup = await (await f.app.request(`/sessions/${f.id}`)).text();
  expect(markup).toContain('data-saved-leaf="metadata"');
  expect(markup).toContain('data-saved-content-leaf="saved-result"');
  const view = required(await f.workspace.viewSession(f.id));
  const observe = vi
    .spyOn(f.workspace, "observeSavedSession")
    .mockResolvedValue({
      kind: "changed",
      view: {
        ...view,
        savedObservation: {
          revision: "new revision",
          leaf: "next metadata",
          contentLeaf: "next result",
        },
      },
    });
  const query = new URLSearchParams({
    revision: "old revision",
    leaf: "metadata",
    contentLeaf: "saved-result",
    through: "u1",
  });
  const changed = await f.app.request(
    `/sessions/${f.id}/saved?${query.toString()}`,
  );
  expect(observe).toHaveBeenLastCalledWith(f.id, {
    deferToolOutput: true,
    revision: "old revision",
    leaf: "metadata",
    contentLeaf: "saved-result",
    through: "u1",
  });
  expect(changed.status).toBe(200);
  expect(changed.headers.get("X-Web-Pi-Content-Leaf")).toBe("next%20result");
  expect(changed.headers.get("X-Web-Pi-Leaf")).toBe("next%20metadata");
  observe.mockResolvedValue({
    kind: "unavailable",
    revision: "checked revision",
  });
  const unavailable = await f.app.request(
    `/sessions/${f.id}/saved?${query.toString()}`,
  );
  expect(unavailable.status).toBe(204);
  expect(unavailable.headers.get("X-Web-Pi-Revision")).toBe(
    "checked%20revision",
  );
  expect(unavailable.headers.get("X-Web-Pi-Content-Leaf")).toBeNull();
  expect(unavailable.headers.get("X-Web-Pi-Leaf")).toBeNull();
  query.set("contentLeaf", "");
  await f.app.request(`/sessions/${f.id}/saved?${query.toString()}`);
  expect(observe).toHaveBeenLastCalledWith(f.id, {
    deferToolOutput: true,
    revision: "old revision",
    leaf: "metadata",
    contentLeaf: null,
    through: "u1",
  });
  observe.mockClear();
  query.delete("contentLeaf");
  expect(
    (await f.app.request(`/sessions/${f.id}/saved?${query.toString()}`)).status,
  ).toBe(400);
  expect(observe).not.toHaveBeenCalled();
});

it.each([false, true])(
  "refreshes saved content and preserves loaded history and disclosures (child: %s)",
  async (child) => {
    const entries: SessionEntry[] = [
      userEntry("u0", null, "Oldest question"),
      tool("a0", "u0", "old-call"),
      result("r0", "a0", "old-call", "Previously loaded output"),
    ];
    for (let i = 1; i <= 40; i += 1) {
      const parent = required(entries.at(-1)).id;
      const answer = assistantEntry(
        `a${String(i)}`,
        `u${String(i)}`,
        `Answer ${String(i)}`,
        100,
      );
      if (
        i === 1 &&
        answer.type === "message" &&
        answer.message.role === "assistant"
      )
        answer.message.content.unshift({
          type: "thinking",
          thinking: "Later reasoning ".repeat(1500),
        });
      entries.push(
        userEntry(`u${String(i)}`, parent, `Question ${String(i)}`),
        answer,
      );
    }
    entries.push(
      userEntry("latest-user", "a40", "Read another file"),
      tool("pending", "latest-user", "pending-call"),
    );
    const initialIds = entries.map((entry) => entry.id);
    const f = fixture(child, entries);
    const markup = await (await f.app.request(`/sessions/${f.id}`)).text();
    const browser = await htmxBrowser(
      markup,
      (request) => f.app.request(request),
      { clock: true },
    );
    const { document, window, requests } = browser;
    const owner = required(document.querySelector("main[data-saved-session]"));
    expect(owner.hasAttribute("hx-sse:connect")).toBe(false);
    f.models.mockClear();
    const sentinel = required(document.querySelector(".load-earlier"));
    await window.eval(
      `htmx.ajax('GET', ${JSON.stringify(required(sentinel.getAttribute("hx-get")))}, {target:'.load-earlier', swap:'outerHTML'})`,
    );
    await expect.poll(() => document.querySelector("#entry-u0")).not.toBeNull();
    const oldest = required(document.querySelector("#entry-u0"));
    expect(
      document.querySelector("#thinking-body-a0-0")?.getAttribute("hx-get"),
    ).toContain("/thinking/0");
    const disclosures = [
      "#process-thinking-a0-0",
      "#thinking-a0-0",
      "#tool-a0--old-call",
      "#process-thinking-pending-0",
      "#tool-pending--pending-call",
    ];
    for (const selector of disclosures) {
      const card = required(
        document.querySelector<HTMLDetailsElement>(selector),
      );
      card.open = true;
      card.dispatchEvent(new window.Event("toggle"));
    }
    await expect
      .poll(() => document.querySelector("#tool-a0--old-call")?.textContent)
      .toContain("Previously loaded output");
    await expect
      .poll(() => document.querySelector("#thinking-a0-0")?.textContent)
      .toContain("Reasoning for a0");
    const deferredRequests = () =>
      requests.filter(
        (request) =>
          /\/(thinking|tool-result)\//.test(request.url) &&
          !request.url.includes("pending-call"),
      ).length;
    const loadedRequests = deferredRequests();
    expect(loadedRequests).toBe(2);
    // Paging may enrich the ordinary session; observation itself must not.
    f.models.mockClear();
    const itemCount = document.querySelectorAll(
      "#messages .message-row",
    ).length;
    expect(itemCount).toBeGreaterThan(0);
    f.stored.entries.push(
      result(
        "pending-result",
        "pending",
        "pending-call",
        "Newly completed tool output",
      ),
    );
    // The saved check swaps a changed transcript, then says so on the log.
    const log = required(document.querySelector("#log"));
    let refreshed = nextEvent(log, "web-pi:saved-after");
    await browser.advanceTime(2000);
    await refreshed;
    expect(
      document.querySelector("#tool-pending--pending-call")?.textContent,
    ).toContain("Newly completed tool output");
    expect(document.querySelectorAll("#messages .message-row")).toHaveLength(
      itemCount,
    );
    f.stored.entries.push(
      assistantEntry(
        "completed",
        "pending-result",
        "Completed answer [local](http://htmx.test/sessions/other) [external](https://example.com/docs)",
        100,
      ),
    );
    refreshed = nextEvent(log, "web-pi:saved-after");
    await browser.advanceTime(2000);
    await refreshed;
    expect(document.querySelector("#entry-completed")?.textContent).toContain(
      "Completed answer",
    );
    expect(
      document
        .querySelector(
          '#entry-completed a[href="http://htmx.test/sessions/other"]',
        )
        ?.getAttribute("target"),
    ).toBe("_self");
    expect(
      document
        .querySelector('#entry-completed a[href="https://example.com/docs"]')
        ?.getAttribute("target"),
    ).toBe("_blank");
    expect(document.querySelector("#entry-u0")).toBe(oldest);
    for (const selector of disclosures)
      expect(
        required(document.querySelector<HTMLDetailsElement>(selector)).open,
      ).toBe(true);
    expect(document.querySelector("#tool-a0--old-call")?.textContent).toContain(
      "Previously loaded output",
    );
    expect(document.querySelector("#thinking-a0-0")?.textContent).toContain(
      "Reasoning for a0",
    );
    expect(deferredRequests()).toBe(loadedRequests);
    expect(f.open).not.toHaveBeenCalled();
    expect(f.models).not.toHaveBeenCalled();
    expect(
      requests.some(
        (request) =>
          new URL(request.url).pathname === `/sessions/${f.id}/events`,
      ),
    ).toBe(false);
    expect(f.stored.entries.map((entry) => entry.id)).toEqual([
      ...initialIds,
      "pending-result",
      "completed",
    ]);
    if (child) {
      expect(document.querySelector("#composer")).toBeNull();
      expect(document.querySelector("#messages [hx-post]")).toBeNull();
    }
  },
);

it.each([
  "![chart](https://img.test/chart.png)",
  "[![chart](https://img.test/chart.png)](./report.md)",
  "[![chart](https://img.test/chart.png)](https://docs.test/report)",
])(
  "keeps a loaded remote image and its link through a saved update: %s",
  async (markdown) => {
    const f = fixture(false, [
      userEntry("u1", null, "Show me the chart"),
      assistantEntry("a1", "u1", markdown, 100),
    ]);
    const browser = await htmxBrowser(
      await (await f.app.request(`/sessions/${f.id}`)).text(),
      (request) => f.app.request(request),
      { clock: true },
    );
    const { document } = browser;
    expect(document.querySelector("#entry-a1 img")).toBeNull();
    required(
      document.querySelector<HTMLElement>("#entry-a1 [data-remote-image]"),
    ).click();
    const image = required(document.querySelector("#entry-a1 img"));
    const navigation = image.closest("[data-file-path], a");
    if (markdown.startsWith("[")) expect(navigation).not.toBeNull();
    f.stored.entries.push(
      userEntry("u2", "a1", "Thanks"),
      assistantEntry("a2", "u2", "You are welcome", 100),
    );
    const refreshed = nextEvent(
      required(document.querySelector("#log")),
      "web-pi:saved-after",
    );
    await browser.advanceTime(2000);
    await refreshed;
    expect(document.querySelector("#entry-a2")).not.toBeNull();
    expect(document.querySelector("#entry-a1 img")).toBe(image);
    expect(image.closest("[data-file-path], a")).toBe(navigation);
  },
);

it("checks ownership on a fetch receipt and keeps feedback through the first live frame", async () => {
  const f = fixture(false, [userEntry("u1", null, "Saved question")]);
  const live = Promise.withResolvers<undefined>();
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}`)).text(),
    async (request) => {
      if (new URL(request.url).pathname === `/sessions/${f.id}/events`)
        await live.promise;
      return f.app.request(request);
    },
    { clock: true },
  );
  const { document, window, requests } = browser;
  const status = () => document.querySelector("#composer-sending")?.textContent;
  const prompts = () =>
    [...document.querySelectorAll("#log [data-user-text]")].map(
      (row) => row.textContent,
    );
  const input = required(document.querySelector("textarea"));
  input.value = "Follow up";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  required(
    document.querySelector<HTMLElement>(".composer-action-primary"),
  ).click();
  try {
    await expect.poll(status).toBe("Updating conversation…");
    await browser.advanceTime(0);
    await expect
      .poll(() =>
        requests.some((request) =>
          request.url.includes("/events?saved=1&through=u1"),
        ),
      )
      .toBe(true);
    expect(status()).toBe("Updating conversation…");
    expect(prompts()).toEqual(["Saved question"]);
  } finally {
    live.resolve(undefined);
  }
  await expect.poll(status).toBe("");
  expect(prompts()).toEqual(["Saved question", "Follow up"]);
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(
    1,
  );
  expect(
    requests.filter((request) => request.url.includes("/saved?")),
  ).toHaveLength(1);
  expect(
    requests.filter((request) => request.url.includes("/events?saved=1")),
  ).toHaveLength(1);
});

it("uses fresh streams for repeated ownership and resumes saved observation after each stop", async () => {
  const f = fixture(false, [userEntry("u1", null, "Saved question")]);
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}`)).text(),
    (request) => f.app.request(request),
    { clock: true },
  );
  browser.window.eval(
    'window.savedTransfers = []; document.addEventListener("web-pi:saved", event => window.savedTransfers.push(JSON.parse(event.detail.data)))',
  );
  const sessionStreams = () =>
    browser.requests.filter(
      (request) => new URL(request.url).pathname === `/sessions/${f.id}/events`,
    );
  expect(sessionStreams()).toHaveLength(0);
  expect(f.open).not.toHaveBeenCalled();
  await f.workspace.activate(f.id);
  await browser.advanceTime(2000);
  await expect.poll(() => sessionStreams().length).toBe(1);
  expect(
    new URL(required(sessionStreams()[0]).url).searchParams.get("saved"),
  ).toBe("1");
  const firstStream = required(
    browser.document.querySelector("main [hx-sse\\:connect]"),
  );
  expect(firstStream.hasAttribute("hidden")).toBe(true);
  expect(firstStream.getAttribute("hx-sse:close")).toBe("web-pi:saved");
  await f.workspace.stop(f.id);
  await expect.poll(() => firstStream.isConnected).toBe(false);
  expect(browser.window.eval("window.savedTransfers[0].contentLeaf")).toBe(
    "u1",
  );
  expect(
    browser.document
      .querySelector("main")
      ?.getAttribute("data-saved-content-leaf"),
  ).toBe("u1");
  f.open.mockClear();
  const stored = required(f.world.store.get(f.id));
  stored.entries.push(
    assistantEntry(
      "external-one",
      required(stored.entries.at(-1)).id,
      "External answer one",
      100,
    ),
  );
  await browser.advanceTime(2000);
  await expect
    .poll(
      () => browser.document.querySelector("#entry-external-one")?.textContent,
    )
    .toContain("External answer one");
  expect(f.open).not.toHaveBeenCalled();
  await f.workspace.activate(f.id);
  await browser.advanceTime(2000);
  await expect.poll(() => sessionStreams().length).toBe(2);
  const secondStream = required(
    browser.document.querySelector("main [hx-sse\\:connect]"),
  );
  expect(secondStream).not.toBe(firstStream);
  const secondRequest = required(sessionStreams()[1]);
  expect(secondRequest.headers.get("Last-Event-ID")).toBeNull();
  expect(new URL(secondRequest.url).searchParams.get("through")).toBe("u1");
  await f.workspace.stop(f.id);
  await expect.poll(() => secondStream.isConnected).toBe(false);
  expect(browser.window.eval("window.savedTransfers[1].contentLeaf")).toBe(
    "external-one",
  );
  expect(
    browser.document
      .querySelector("main")
      ?.getAttribute("data-saved-content-leaf"),
  ).toBe("external-one");
  f.open.mockClear();
  const saved = required(f.world.store.get(f.id));
  saved.entries.push(
    userEntry(
      "external-two",
      required(saved.entries.at(-1)).id,
      "External question two",
    ),
  );
  await browser.advanceTime(2000);
  await expect
    .poll(
      () => browser.document.querySelector("#entry-external-two")?.textContent,
    )
    .toContain("External question two");
  expect(f.open).not.toHaveBeenCalled();
  expect(sessionStreams()).toHaveLength(2);
});

it("resets a saved window absent from the owned branch without losing pending notices", async () => {
  const f = fixture(false, [
    userEntry("old-user", null, "Old branch question"),
    assistantEntry("old-answer", "old-user", "Old branch answer", 100),
    userEntry("active-user", null, "Active branch question"),
    assistantEntry("active-answer", "active-user", "Active branch answer", 100),
  ]);
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}?leaf=old-answer`)).text(),
    (request) => f.app.request(request),
    { clock: true },
  );
  const oldLog = required(browser.document.querySelector("#log"));
  expect(browser.document.querySelector("#entry-old-answer")).not.toBeNull();
  expect(browser.document.querySelector("#entry-active-answer")).toBeNull();
  await f.workspace.activate(f.id);
  await f.workspace.reload(f.id);
  await browser.advanceTime(2000);
  await expect
    .poll(() => browser.document.querySelector("#entry-active-answer"))
    .not.toBeNull();
  expect(browser.document.querySelector("#entry-old-answer")).toBeNull();
  expect(browser.document.querySelector("#log")).not.toBe(oldLog);
  await expect
    .poll(() => browser.document.querySelector("#toasts")?.textContent)
    .toContain("Resources reloaded.");
  expect(browser.document.querySelector("#toasts")?.textContent).not.toContain(
    "Live updates failed",
  );
});

it("returns to saved observation when ownership ends before the stream connects", async () => {
  const f = fixture(false, [userEntry("u1", null, "Saved question")]);
  let stoppedBeforeConnect = false;
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}`)).text(),
    async (request) => {
      if (new URL(request.url).pathname === `/sessions/${f.id}/events`) {
        await f.workspace.stop(f.id);
        stoppedBeforeConnect = true;
      }
      return f.app.request(request);
    },
    { clock: true },
  );
  await f.workspace.activate(f.id);
  await browser.advanceTime(2000);
  await expect.poll(() => stoppedBeforeConnect).toBe(true);
  await expect
    .poll(() => browser.document.querySelector("main [hx-sse\\:connect]"))
    .toBeNull();
  f.open.mockClear();
  const stored = required(f.world.store.get(f.id));
  stored.entries.push(
    assistantEntry(
      "external-race",
      required(stored.entries.at(-1)).id,
      "External answer after race",
      100,
    ),
  );
  await browser.advanceTime(2000);
  await expect
    .poll(
      () => browser.document.querySelector("#entry-external-race")?.textContent,
    )
    .toContain("External answer after race");
  expect(f.open).not.toHaveBeenCalled();
});

it.each(["initial", "reconnect"])(
  "recovers a missed stop on %s from the rendered branch without losing history or accepting a rewind",
  async (connection) => {
    const entries: SessionEntry[] = [];
    for (let i = 0; i < 35; i += 1) {
      entries.push(
        userEntry(
          `u${String(i)}`,
          entries.at(-1)?.id ?? null,
          `Question ${String(i)}`,
        ),
        assistantEntry(
          `a${String(i)}`,
          `u${String(i)}`,
          `Answer ${String(i)}`,
          100,
        ),
      );
    }
    const f = fixture(false, entries);
    await f.workspace.activate(f.id);
    const live = required(f.world.runtime.get(f.id));
    let subscribers = 0;
    const subscribe = live.subscribe.bind(live);
    vi.spyOn(live, "subscribe").mockImplementation((listener) => {
      subscribers += 1;
      const unsubscribe = subscribe(listener);
      return () => {
        subscribers -= 1;
        unsubscribe();
      };
    });
    const snapshot = live.snapshot.bind(live);
    let running = false;
    let turnStart = entries.length;
    const partial = assistantEntry(
      "partial-fixture",
      null,
      "Unsettled live tail",
      100,
    );
    if (partial.type !== "message" || partial.message.role !== "assistant")
      throw new Error("Invalid partial fixture");
    const partialMessage = partial.message;
    vi.spyOn(live, "snapshot").mockImplementation(() => {
      const current = snapshot();
      return running
        ? {
            ...current,
            turnStart,
            partial: partialMessage,
            status: {
              ...current.status,
              running: true,
              compacting: true,
              queue: [{ behavior: "steer", text: "Queued while owned" }],
              statuses: { task: "Owned extension status" },
              widgets: [
                {
                  key: "owned-widget",
                  lines: ["Owned widget"],
                  placement: "aboveEditor",
                },
              ],
              dialog: {
                id: "owned-dialog",
                method: "input",
                title: "Owned extension dialog",
              },
              custom: { id: "owned-panel", lines: ["Owned terminal panel"] },
            },
          }
        : current;
    });
    const advance = async () => {
      f.stored.entries.push(
        userEntry("new-settled-user", "a34", "Delivered while owned"),
        assistantEntry(
          "new-settled-answer",
          "new-settled-user",
          "New settled answer",
          100,
        ),
        {
          type: "session_info",
          id: "settled-meta",
          parentId: "new-settled-answer",
          timestamp: "2026-09-01T00:00:00.000Z",
          name: "Settled name",
        },
      );
      turnStart = f.stored.entries.length;
      f.stored.entries.push(
        userEntry("live-user", "settled-meta", "Read while owned"),
        tool("live-tool", "live-user", "live-call"),
        result(
          "live-result",
          "live-tool",
          "live-call",
          "Delivered tool output",
        ),
        {
          type: "session_info",
          id: "live-meta",
          parentId: "live-result",
          timestamp: "2026-09-01T00:00:00.000Z",
          name: "Live name",
        },
      );
      running = true;
      await live.navigateTree(
        connection === "initial" ? "live-meta" : "live-tool",
      );
    };
    if (connection === "initial") await advance();
    const connect = Promise.withResolvers<undefined>();
    const transport = disconnectable(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === `/sessions/${f.id}/events` && connection === "initial")
        await connect.promise;
      return f.app.request(request);
    });
    const browser = await htmxBrowser(
      await (await f.app.request(`/sessions/${f.id}`)).text(),
      (request) =>
        new URL(request.url).pathname === "/events"
          ? new Response("")
          : transport.request(request),
      { clock: true },
    );
    const { document, window } = browser;
    const sentinel = required(document.querySelector(".load-earlier"));
    await window.eval(
      `htmx.ajax('GET', ${JSON.stringify(required(sentinel.getAttribute("hx-get")))}, {target:'.load-earlier', swap:'outerHTML'})`,
    );
    const oldest = required(document.querySelector("#entry-u0"));
    const log = required(document.querySelector("#log"));
    if (connection === "reconnect") {
      await expect.poll(() => subscribers).toBe(1);
      await advance();
      await browser.advanceTime(100);
      await expect
        .poll(
          () =>
            document.querySelector("#entry-new-settled-answer")?.textContent,
        )
        .toContain("New settled answer");
      await expect
        .poll(() => document.querySelector("#turn")?.textContent)
        .toContain("Unsettled live tail");
      // The tool result and metadata arrive in a same-turn tail morph. A
      // missed stop must use these newer leaves, not the whole turn's pair.
      const recovery = () =>
        document.querySelector("template[data-live-recovery]");
      expect(recovery()?.getAttribute("data-leaf")).toBe("live-tool");
      await live.navigateTree("live-meta");
      await browser.advanceTime(100);
      await expect
        .poll(() => recovery()?.getAttribute("data-leaf"))
        .toBe("live-meta");
    }
    expect(document.querySelector("#turn")?.textContent).toContain(
      "Unsettled live tail",
    );
    expect(
      document.querySelector(
        '#turn #compaction-status.compaction-marker.is-running[role="status"]',
      )?.textContent,
    ).toBe("Compacting…");
    await expect
      .poll(() => document.querySelector("#shelf")?.textContent)
      .toContain("Owned widget");
    await expect
      .poll(() => document.querySelector("#extension-dialog dialog"))
      .not.toBeNull();
    await expect
      .poll(() => document.querySelector("#custom-ui dialog"))
      .not.toBeNull();
    expect(
      document.querySelector("#session-state")?.hasAttribute("data-running"),
    ).toBe(true);
    expect(
      document.querySelector('#composer button[aria-label="Stop agent"]'),
    ).not.toBeNull();
    expect(
      document.querySelector("#context-compact")?.hasAttribute("disabled"),
    ).toBe(true);
    const selector = required(document.querySelector("#model-selector"));
    const selectedModel = required(
      selector.querySelector("#model-trigger"),
    ).textContent;
    const stoppedControls = () => {
      expect(
        document.querySelector("#session-state")?.hasAttribute("data-running"),
      ).toBe(false);
      expect(
        document.querySelector("#composer")?.hasAttribute("data-running"),
      ).toBe(false);
      expect(
        document.querySelector('#composer button[aria-label="Stop agent"]'),
      ).toBeNull();
      expect(
        document.querySelector("#context-compact")?.hasAttribute("disabled"),
      ).toBe(false);
      expect(
        document.querySelector("#turn .compaction-marker.is-running"),
      ).toBeNull();
      expect(document.querySelector("#turn .chat-activity")).toBeNull();
      expect(
        document
          .querySelector("#context-readout")
          ?.hasAttribute("data-context-readout"),
      ).toBe(false);
      expect(document.querySelector("#status .composer-queue")).toBeNull();
      expect(document.querySelector("#shelf")?.textContent).toBe("");
      expect(document.querySelector("#shelf")?.hasAttribute("hidden")).toBe(
        true,
      );
      expect(document.querySelector("#extension-dialog")?.textContent).toBe("");
      expect(document.querySelector("#custom-ui")?.textContent).toBe("");
      expect(document.querySelector("#model-selector")).toBe(selector);
      expect(selector.querySelector("#model-trigger")?.textContent).toBe(
        selectedModel,
      );
      expect(
        selector.querySelector("#model-trigger")?.hasAttribute("disabled"),
      ).toBe(false);
    };
    if (connection === "reconnect") {
      required(transport.connections[0]).disconnect();
      await expect.poll(() => subscribers).toBe(0);
    }
    await f.workspace.stop(f.id);
    f.open.mockClear();
    f.models.mockClear();
    const availableModels = vi.spyOn(f.world.models, "listAvailable");
    const thinking = vi.spyOn(f.world.models, "resolveThinking");
    // A real rewind can retain the metadata tip while removing a raw tool result.
    // Do not clear the live tail or replace its completed card until a safe read.
    const resultIndex = f.stored.entries.findIndex(
      (entry) => entry.id === "live-result",
    );
    const removed = required(f.stored.entries.splice(resultIndex, 1)[0]);
    const metadata = required(
      f.stored.entries.find((entry) => entry.id === "live-meta"),
    );
    metadata.parentId = "live-tool";
    connect.resolve(undefined);
    const observations: string[] = [];
    const observe = f.workspace.observeSavedSession.bind(f.workspace);
    vi.spyOn(f.workspace, "observeSavedSession").mockImplementation(
      async (...args) => {
        const update = await observe(...args);
        observations.push(update.kind);
        return update;
      },
    );
    await browser.advanceTime(4000);
    await expect.poll(() => observations).toContain("unavailable");
    const savedRequest = required(
      browser.requests.find((request) =>
        new URL(request.url).pathname.endsWith("/saved"),
      ),
    );
    expect(Object.fromEntries(new URL(savedRequest.url).searchParams)).toEqual({
      revision: "",
      leaf: "live-meta",
      contentLeaf: "live-result",
      through: "u0",
    });
    expect(document.querySelector("#turn")?.textContent).toContain(
      "Unsettled live tail",
    );
    expect(document.querySelector("#entry-u0")).toBe(oldest);
    stoppedControls();
    if (connection === "reconnect")
      expect(
        required(transport.connections[1]).request.headers.get("Last-Event-ID"),
      ).toBe("settled=settled-meta");
    f.stored.entries.splice(resultIndex, 0, removed);
    metadata.parentId = "live-result";
    f.stored.entries.push(
      assistantEntry(
        "external-recovered",
        "live-meta",
        "Recovered external answer",
        100,
      ),
      userEntry("sibling", "a34", "Do not select this sibling"),
    );
    f.stored.leafId = "sibling";
    await browser.advanceTime(2000);
    await expect
      .poll(
        () => document.querySelector("#entry-external-recovered")?.textContent,
      )
      .toContain("Recovered external answer");
    expect(document.querySelector("#entry-sibling")).toBeNull();
    expect(
      document.querySelector("#entry-new-settled-answer")?.textContent,
    ).toContain("New settled answer");
    expect(
      document.querySelectorAll("#tool-live-tool--live-call"),
    ).toHaveLength(1);
    expect(document.querySelector("#turn")?.textContent).toBe("");
    expect(document.querySelector("#entry-u0")).toBe(oldest);
    expect(document.querySelector("#log")).toBe(log);
    expect(document.querySelector(".load-earlier")).toBeNull();
    stoppedControls();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.models).not.toHaveBeenCalled();
    expect(availableModels).not.toHaveBeenCalled();
    expect(thinking).not.toHaveBeenCalled();
  },
);

it("observes an empty saved session and keeps its last good content when the file disappears", async () => {
  const f = fixture(false, []);
  let unavailable = false;
  const browser = await htmxBrowser(
    await (await f.app.request(`/sessions/${f.id}`)).text(),
    async (request) => {
      const response = await f.app.request(request);
      if (response.headers.get("X-Web-Pi-Saved") === "unavailable") {
        expect(response.status).toBe(204);
        unavailable = true;
      }
      return response;
    },
    { clock: true },
  );
  const { document } = browser;
  expect(
    document.querySelector("main")?.getAttribute("data-saved-content-leaf"),
  ).toBe("");
  f.models.mockClear();
  f.stored.entries.push(userEntry("first", null, "First saved message"));
  await browser.advanceTime(1999);
  expect(
    browser.requests.some(
      (request) => new URL(request.url).pathname === `/sessions/${f.id}/saved`,
    ),
  ).toBe(false);
  await browser.advanceTime(1);
  await expect
    .poll(() => document.querySelector("#entry-first")?.textContent)
    .toContain("First saved message");
  const owner = required(
    document.querySelector<HTMLElement>("main[data-saved-session]"),
  );
  expect(owner.dataset["savedContentLeaf"]).toBe("first");
  f.world.store.delete(f.id);
  const response = await f.app.request(
    `/sessions/${f.id}/saved?${new URLSearchParams({ revision: owner.dataset["savedRevision"] ?? "", contentLeaf: owner.dataset["savedContentLeaf"] ?? "" }).toString()}`,
  );
  expect(response.status).toBe(204);
  expect(response.headers.get("X-Web-Pi-Saved")).toBe("unavailable");
  await browser.advanceTime(2000);
  await expect.poll(() => unavailable).toBe(true);
  expect(document.querySelector("#entry-first")?.textContent).toContain(
    "First saved message",
  );
  expect(f.open).not.toHaveBeenCalled();
  expect(f.models).not.toHaveBeenCalled();
});
