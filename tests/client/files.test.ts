import type { HtmxRequestCtx } from "htmx.org";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  area,
  byId,
  click,
  field,
  flush,
  htmx,
  htmxEvent,
  keydown,
  mockFetch,
  mount,
  query,
  setRect,
  text,
  type,
} from "./helpers.ts";

// The file panel's browser half: tabs and their per-tab state, what the
// viewer asks htmx for, the watch stream, the explorer tree's keyboard, and
// the selection that becomes an `@` mention.

function load() {
  return import("@web/client/files");
}

/** What a viewer fragment carries: the toolbar hooks and numbered lines. */
function viewer(path: string, mode = "source", lines = 3): string {
  const source = Array.from(
    { length: lines },
    (_, index) =>
      `<span class="file-source-line" data-line-number="${String(index + 1)}">` +
      `<span class="file-source-line-content">line ${String(index + 1)}</span></span>`,
  ).join("\n");
  return (
    `<div class="file-viewer-shell" data-path="/repo/one/${path}" data-relative="${path}" data-mode="${mode}">` +
    '<div class="file-viewer-toolbar">' +
    '<span class="file-viewer-live" title="Not watching"><span class="file-viewer-live-indicator"></span><span class="file-viewer-live-label">static</span></span>' +
    '<span class="file-viewer-measured"></span>' +
    '<button type="button" data-mention-file>@</button>' +
    '<button type="button" data-wrap-toggle aria-pressed="false">wrap</button>' +
    "</div>" +
    `<div class="file-viewer-content"><pre class="file-source-view">${source}</pre></div></div>`
  );
}

function treeItem(
  path: string,
  options: { dir?: boolean; open?: boolean; children?: string } = {},
): string {
  const name = path.split("/").pop() ?? path;
  const open = options.open === true;
  const row = `<div class="file-tree-row"><span class="catppuccin-file-icon"></span><span>${name}</span><button type="button" class="file-tree-action" data-mention="${path}">@</button></div>`;
  if (options.dir !== true) {
    return `<div class="file-tree-node" role="treeitem" tabindex="-1" data-path="${path}" data-name="${name}">${row}</div>`;
  }
  return `<div class="file-tree-node" role="treeitem" tabindex="-1" data-path="${path}" data-name="${name}" data-dir="1" aria-expanded="${String(open)}">${row}<div role="group" data-children${open ? "" : " hidden"}>${options.children ?? ""}</div></div>`;
}

function page(
  options: { session?: string; tree?: string; changes?: number } = {},
): void {
  const session = options.session ?? "s1";
  mount(
    `<main data-session-id="${session}" data-cwd="/repo/one">` +
      '<form id="composer"><textarea id="composer-text"></textarea></form>' +
      '<button type="button" id="file-panel-toggle" aria-expanded="false"></button>' +
      '<div class="panel-resize-handle right-panel-resize-handle" tabindex="0"></div>' +
      '<div id="file-explorer">' +
      '<button type="button" id="explorer-search-toggle" aria-pressed="false"></button>' +
      '<div id="file-search-field" hidden><input id="file-search"></div>' +
      '<button type="button" id="explorer-changes-toggle" aria-pressed="false"></button>' +
      `<div id="file-tree" role="tree"${options.changes === undefined ? "" : ` data-changes="${String(options.changes)}"`}>${options.tree ?? ""}</div>` +
      "</div>" +
      '<div id="file-panel" class="right-panel-container right-panel-closed">' +
      '<div id="file-tabs" role="tablist" hidden></div>' +
      '<button type="button" id="file-panel-close"></button>' +
      '<div id="file-view" hx-sync="#file-view:replace"><div>No file open</div></div>' +
      "</div></main>",
  );
}

class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  closed = false;
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close(): void {
    this.closed = true;
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

function streams(): FakeEventSource[] {
  return FakeEventSource.instances;
}

function connect(): void {
  streams().at(-1)?.dispatchEvent(new Event("connected"));
}

/** Answers the last viewer request with a fragment, as htmx would swap it. */
async function deliver(html: string): Promise<void> {
  byId("file-view").innerHTML = html;
  htmxEvent(byId("file-view"), "htmx:after:settle");
  await flush();
}

// Hold the transport, not the client lifecycle. Even an aborted request can
// deliver here so the tests prove rejection before a swap, not just cancellation.
function delayedViewers() {
  const requests: {
    ctx: HtmxRequestCtx;
    respond: (html: string, status?: number) => Promise<void>;
    fail: () => Promise<void>;
  }[] = [];
  const emit = (ctx: HtmxRequestCtx, name: string) => {
    const event = new CustomEvent(name, {
      bubbles: true,
      cancelable: true,
      detail: { ctx },
    });
    (ctx.sourceElement.isConnected
      ? ctx.sourceElement
      : document
    ).dispatchEvent(event);
    return !event.defaultPrevented;
  };
  htmx().ajax.mockImplementation((_verb, url, options) => {
    const { target, source = target } = options as {
      target: HTMLElement;
      source?: HTMLElement;
    };
    const controller = new AbortController();
    const ctx: HtmxRequestCtx = {
      sourceElement: source,
      sourceEvent: null,
      target,
      swap: "innerHTML",
      select: "",
      selectOOB: "",
      push: false,
      replace: false,
      transition: false,
      request: {
        action: url,
        method: "GET",
        headers: {},
        validate: false,
        signal: controller.signal,
        abort: () => {
          controller.abort();
        },
        credentials: "same-origin",
        mode: "same-origin",
      },
    };
    if (!emit(ctx, "htmx:config:request")) return Promise.resolve();
    return new Promise<void>((resolve) => {
      requests.push({
        ctx,
        async respond(html, status = 200) {
          ctx.response = {
            raw: new Response(html, { status }),
            status,
            headers: new Headers(),
          };
          if (emit(ctx, "htmx:before:response")) {
            ctx.text = html;
            if (emit(ctx, "htmx:after:request")) {
              if (status >= 400) emit(ctx, "htmx:response:error");
              if (emit(ctx, "htmx:before:swap")) {
                target.innerHTML = html;
                htmxEvent(target, "htmx:after:settle");
              }
            }
          }
          resolve();
          await flush();
        },
        async fail() {
          emit(ctx, "htmx:error");
          resolve();
          await flush();
        },
      });
    });
  });
  return requests;
}

function tabs(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("#file-tabs .file-tab")];
}

function ajaxUrls(): string[] {
  return htmx().ajax.mock.calls.map((call) => call[1]);
}

describe("file panel width", () => {
  it.each([
    ["pi-right-panel-width", "420px"],
    ["web-pi-right-panel-width", "450px"],
  ])("restores only the current preference key: %s", async (key, expected) => {
    localStorage.setItem(key, "450");
    window.innerWidth = 1000;
    page();
    setRect(query("main"), { width: 1000 });
    const { setUpFiles } = await load();
    setUpFiles();
    expect(
      document.documentElement.style.getPropertyValue("--right-panel-width"),
    ).toBe(expected);
  });
});

describe("file panel focus", () => {
  it("keeps controls and resize handle inert only while closed and returns to the toggle", async () => {
    page();
    const { setUpFiles } = await load();
    setUpFiles();
    const toggle = byId("file-panel-toggle");
    const handle = query(".right-panel-resize-handle");
    expect(handle.inert).toBe(true);
    expect(byId("file-panel").inert).toBe(true);
    toggle.focus();
    click(toggle);
    expect(handle.inert).toBe(false);
    expect(byId("file-panel").inert).toBe(false);
    expect(document.activeElement).toBe(byId("file-panel-close"));
    expect(keydown(byId("file-panel-close"), "Escape").defaultPrevented).toBe(
      false,
    );
    click(byId("file-panel-close"));
    expect(handle.inert).toBe(true);
    expect(byId("file-panel").inert).toBe(true);
    expect(document.activeElement).toBe(toggle);
  });

  it.each([false, true])(
    "does not rotate an open file column over the focused draft (switching: %s)",
    async (switching) => {
      window.innerWidth = 1200;
      page();
      const { setUpFiles, openFile } = await load();
      setUpFiles();
      openFile("/repo/one/a.ts");
      expect(byId("file-panel").inert).toBe(false);
      const field = byId("composer-text");
      if (switching) {
        field.id = "";
        field.className = "opening-draft";
      }
      field.focus();
      window.innerWidth = 720;
      window.dispatchEvent(new Event("resize"));
      expect(byId("file-panel").inert).toBe(true);
      expect(document.activeElement).toBe(field);
    },
  );

  it.each([390, 800, 959])(
    "dismisses the overlay at %i before shell abort, after dialogs and popovers",
    async (width) => {
      window.innerWidth = width;
      page();
      byId("composer").dataset["sessionId"] = "s1";
      const fetch = mockFetch(() => text(""));
      const { setUpShell } = await import("@web/client/shell");
      const { setUpFiles, openFile } = await load();
      setUpShell();
      setUpFiles();
      const opener = byId("explorer-search-toggle");
      opener.focus();
      openFile("/repo/one/a.ts");
      const panel = byId("file-panel");
      expect(panel.contains(document.activeElement)).toBe(true);
      document.body.insertAdjacentHTML(
        "beforeend",
        "<dialog open></dialog><div popover></div>",
      );
      expect(keydown(query("dialog"), "Escape").defaultPrevented).toBe(false);
      query("dialog").remove();
      query("[popover]").showPopover();
      expect(keydown(document.body, "Escape").defaultPrevented).toBe(false);
      query("[popover]").hidePopover();
      expect(panel.inert).toBe(false);
      expect(keydown(byId("file-panel-close"), "Escape").defaultPrevented).toBe(
        true,
      );
      expect(panel.inert).toBe(true);
      expect(document.activeElement).toBe(opener);
      expect(fetch).not.toHaveBeenCalled();
      keydown(document.body, "Escape");
      expect(fetch).toHaveBeenCalledExactlyOnceWith("/sessions/s1/abort", {
        method: "POST",
      });
    },
  );

  it("falls back to the toggle if the opener was swapped away and protects a composer behind the overlay", async () => {
    window.innerWidth = 640;
    page();
    const { setUpFiles, openFile } = await load();
    setUpFiles();
    const opener = byId("explorer-search-toggle");
    opener.focus();
    openFile("/repo/one/a.ts");
    opener.remove();
    const onFormKey = vi.fn();
    byId("composer").addEventListener("keydown", onFormKey);
    area().focus();
    expect(keydown(area(), "Escape").defaultPrevented).toBe(true);
    expect(onFormKey).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byId("file-panel-toggle"));
  });
});

describe("file panel replacement", () => {
  it("releases the old watcher and tabs, then binds the replacement without duplicate opens", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("old.ts");
    connect();
    await deliver(viewer("old.ts"));
    const oldStream = streams()[0];
    const oldHandle = query(".right-panel-resize-handle");
    const oldBody = document.body;
    const replacement = document.createElement("body");
    replacement.innerHTML = oldBody.innerHTML.replaceAll(
      'data-session-id="s1"',
      'data-session-id="s2"',
    );
    oldBody.replaceWith(replacement);
    htmxEvent(document.body, "htmx:after:process");
    htmxEvent(document.body, "htmx:after:process");
    expect(oldStream?.closed).toBe(true);
    expect(tabs()).toHaveLength(0);
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    expect(byId("file-view").textContent).toBe("No file open");
    keydown(oldHandle, "Home");
    expect(localStorage.getItem("web-pi-right-panel-width")).toBeNull();
    keydown(query(".right-panel-resize-handle"), "Home");
    expect(localStorage.getItem("web-pi-right-panel-width")).toBe("300");
    click(byId("file-panel-toggle"));
    expect(byId("file-panel").classList.contains("right-panel-open")).toBe(
      true,
    );
    click(byId("file-panel-close"));
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    // Where the panel overlays the conversation, its backdrop closes it.
    click(byId("file-panel-toggle"));
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="right-panel-overlay-backdrop"></div>',
    );
    click(query(".right-panel-overlay-backdrop"));
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    expect(document.body.dataset["filePanel"]).toBe("closed");
    const link = document.createElement("a");
    link.dataset["filePath"] = "new.ts";
    document.body.append(link);
    const beforeOpen = ajaxUrls().length;
    click(link);
    connect();
    expect(ajaxUrls()).toHaveLength(beforeOpen + 1);
    await deliver(viewer("new.ts"));
    expect(tabs()).toHaveLength(1);
    expect(streams().at(-1)?.url).toContain("session=s2");
    const requests = ajaxUrls().length;
    oldStream?.dispatchEvent(new Event("change"));
    expect(ajaxUrls()).toHaveLength(requests);
  });

  it("ignores a pending old viewer completion after cleanup", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    let complete: (() => void) | undefined;
    htmx().ajax.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    openFile("old.ts");
    connect();
    const oldStream = streams()[0];
    htmxEvent(byId("file-panel"), "htmx:before:cleanup");
    expect(oldStream?.closed).toBe(true);
    page({ session: "s2" });
    htmxEvent(document.body, "htmx:after:process");
    complete?.();
    await flush();
    expect(streams()).toHaveLength(1);
    expect(tabs()).toHaveLength(0);
  });
});

describe("opening files", () => {
  it("waits for registration, coalesces early changes and retires a slow watch", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    openFile("/repo/one/b.ts");
    streams()[0]?.dispatchEvent(new Event("connected"));
    streams()[1]?.dispatchEvent(new Event("change"));
    expect(ajaxUrls()).toHaveLength(0);
    expect(query('[role="status"]').textContent).toBe("Loading b.ts…");
    connect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(ajaxUrls()).toHaveLength(1);
    expect(ajaxUrls()[0]).toContain("b.ts");
  });

  it.each(["error", "watch-error", "timeout"])(
    "still reads static files on watch %s",
    async (failure) => {
      page();
      const { openFile, setUpFiles } = await load();
      setUpFiles();
      openFile("/repo/one/a.ts");
      if (failure !== "timeout")
        streams()[0]?.dispatchEvent(new Event(failure));
      await vi.advanceTimersByTimeAsync(2000);
      expect(ajaxUrls()).toHaveLength(1);
      connect();
      expect(ajaxUrls()).toHaveLength(failure === "watch-error" ? 1 : 2);
    },
  );

  it.each([
    ["s2", "/repo/one"],
    ["", "/repo/two"],
  ])(
    "clears tabs across persistent-shell navigation to %s %s",
    async (session, cwd) => {
      page({ session: session === "" ? "" : "s1" });
      const { openFile, setUpFiles } = await load();
      setUpFiles();
      const requests = delayedViewers();
      openFile("/repo/one/a.ts");
      connect();
      await requests[0]?.respond(viewer("a.ts"));
      openFile("/repo/one/b.ts");
      connect();
      const main = query("main");
      const replacement = document.createElement("main");
      replacement.dataset["sessionId"] = session;
      replacement.dataset["cwd"] = cwd;
      replacement.append(...main.children);
      main.replaceWith(replacement);
      htmxEvent(replacement, "htmx:after:process");
      expect(tabs()).toHaveLength(0);
      expect(streams()[1]?.closed).toBe(true);
      expect(requests[1]?.ctx.request.signal.aborted).toBe(true);
      await requests[1]?.respond(viewer("b.ts"));
      expect(byId("file-view").textContent).toBe("No file open");
      openFile("/repo/one/a.ts");
      expect(byId("file-view").textContent).toBe("Loading a.ts…");
    },
  );

  it("immediately replaces empty or previous content while a viewer request is delayed", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/brief.md");
    connect();
    expect(byId("file-view").textContent).toContain("Loading brief.md…");
    expect(byId("file-view").textContent).not.toContain("No file open");
    expect(query('[role="status"]').textContent).toContain("brief.md");
    expect(byId("file-view").getAttribute("aria-busy")).toBe("true");
    await requests[0]?.respond(viewer("brief.md"));
    expect(query(".file-viewer-shell").dataset["path"]).toBe(
      "/repo/one/brief.md",
    );
    expect(byId("file-view").hasAttribute("aria-busy")).toBe(false);
    openFile("/repo/one/next.md");
    connect();
    expect(byId("file-view").textContent).toContain("Loading next.md…");
    expect(byId("file-view").querySelector(".file-viewer-shell")).toBeNull();
    // A previous swap can finish settling after the next open starts.
    htmxEvent(byId("file-view"), "htmx:after:settle");
    expect(byId("file-view").getAttribute("aria-busy")).toBe("true");
  });

  it.each([403, 404, 500, "network"])(
    "ends loading truthfully after a %s failure and can reopen",
    async (failure) => {
      page();
      const { openFile, setUpFiles } = await load();
      setUpFiles();
      const requests = delayedViewers();
      openFile("/repo/one/<brief>.md");
      connect();
      if (failure === "network") await requests[0]?.fail();
      else await requests[0]?.respond("Cannot read that file", Number(failure));
      expect(query('[role="status"]').textContent).toBe(
        "Could not load <brief>.md. Open the file again to retry.",
      );
      expect(byId("file-view").hasAttribute("aria-busy")).toBe(false);
      expect(byId("file-view").querySelector("brief")).toBeNull();
      openFile("/repo/one/<brief>.md");
      expect(query('[role="status"]').textContent).toBe("Loading <brief>.md…");
      await requests[1]?.respond(viewer("<brief>.md"));
      expect(byId("file-view").querySelector('[role="status"]')).toBeNull();
    },
  );

  it("keeps a named error status when a mode button has been removed during loading", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/brief.md");
    connect();
    await requests[0]?.respond(viewer("brief.md"));
    const source = document.createElement("button");
    query(".file-viewer-toolbar").append(source);
    void htmx().ajax(
      "GET",
      "/files/view?session=s1&path=%2Frepo%2Fone%2Fbrief.md&mode=preview",
      { target: byId("file-view"), source },
    );
    expect(source.isConnected).toBe(false);
    await requests[1]?.respond("Not found", 404);
    expect(query('[role="status"]').textContent).toBe(
      "Could not load brief.md. Open the file again to retry.",
    );
    expect(byId("file-view").hasAttribute("aria-busy")).toBe(false);
  });

  it("keeps the latest of overlapping opens, even when older responses or errors arrive last", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.ts");
    connect();
    openFile("/repo/one/b.ts");
    connect();
    openFile("/repo/one/c.ts");
    connect();
    expect(requests).toHaveLength(3);
    expect(requests[0]?.ctx.request.signal.aborted).toBe(true);
    await requests[0]?.respond(viewer("a.ts"));
    expect(query('[role="status"]').textContent).toBe("Loading c.ts…");
    await requests[2]?.respond(viewer("c.ts"));
    await requests[1]?.respond("Not found", 404);
    await requests[0]?.fail();
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/c.ts");
    expect(
      tabs().find((tab) => tab.getAttribute("aria-selected") === "true")
        ?.dataset["path"],
    ).toBe("/repo/one/c.ts");
  });

  it("rejects a superseded mode response, including one whose body was already read", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.md");
    connect();
    await requests[0]?.respond(viewer("a.md"));
    void htmx().ajax(
      "GET",
      "/files/view?session=s1&path=%2Frepo%2Fone%2Fa.md&mode=preview",
      { target: byId("file-view") },
    );
    expect(query('[role="status"]').textContent).toBe("Loading a.md…");
    openFile("/repo/one/b.ts");
    connect();
    const old = requests[1]?.ctx;
    const swap = new CustomEvent("htmx:before:swap", {
      bubbles: true,
      cancelable: true,
      detail: { ctx: old, tasks: [] },
    });
    byId("file-view").dispatchEvent(swap);
    expect(swap.defaultPrevented).toBe(true);
    await requests[1]?.respond(viewer("a.md", "preview"));
    expect(query('[role="status"]').textContent).toBe("Loading b.ts…");
    await requests[2]?.respond(viewer("b.ts"));
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/b.ts");
  });

  it("cannot repopulate a closed tab or a replacement panel with a late response", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.ts");
    connect();
    openFile("/repo/one/b.ts");
    connect();
    click(query('.file-tab[data-path="/repo/one/b.ts"] + [data-close]'));
    connect();
    expect(query('[role="status"]').textContent).toBe("Loading a.ts…");
    await requests[1]?.respond(viewer("b.ts"));
    expect(query('[role="status"]').textContent).toBe("Loading a.ts…");
    click(query(".file-tab + [data-close]"));
    await requests[2]?.respond(viewer("a.ts"));
    expect(byId("file-view").textContent).toBe("No file open");
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    openFile("/repo/one/c.ts");
    connect();
    htmxEvent(byId("file-panel"), "htmx:before:cleanup");
    page({ session: "s2" });
    htmxEvent(document.body, "htmx:after:process");
    await requests[3]?.respond(viewer("c.ts"));
    expect(byId("file-view").textContent).toBe("No file open");
    expect(tabs()).toHaveLength(0);
  });

  it("does not reopen a panel hidden while its file was loading", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.ts");
    connect();
    click(byId("file-panel-close"));
    await requests[0]?.respond(viewer("a.ts"));
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    expect(streams()[0]?.closed).toBe(true);
    click(byId("file-panel-toggle"));
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/a.ts");
  });

  it("opens a tab, the panel, and asks htmx for the viewer in the session's scope", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    expect(document.body.dataset["filePanel"]).toBe("closed");
    openFile("/repo/one/src/a.ts");
    const panel = byId("file-panel");
    expect(panel.classList.contains("right-panel-open")).toBe(true);
    expect(document.body.dataset["filePanel"]).toBe("open");
    expect(byId("file-panel-toggle").getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(byId("file-panel-toggle").title).toBe("Hide file panel");
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[0]?.textContent).toContain("a.ts");
    expect(byId("file-tabs").hidden).toBe(false);
    connect();
    expect(ajaxUrls()).toEqual([
      "/files/view?session=s1&path=%2Frepo%2Fone%2Fsrc%2Fa.ts",
    ]);
    await deliver(viewer("src/a.ts"));
    expect(streams()).toHaveLength(1);
    expect(streams()[0]?.url).toBe(
      "/files/watch?path=%2Frepo%2Fone%2Fsrc%2Fa.ts&session=s1",
    );
    expect(query(".file-viewer-live").title).toBe("Live sync active");
    expect(query(".file-viewer-live-label").textContent).toBe("live");
    expect(query(".file-viewer-live").classList.contains("is-live")).toBe(true);
    streams()[0]?.dispatchEvent(new Event("error"));
    expect(query(".file-viewer-live-label").textContent).toBe("static");
    expect(query(".file-viewer-live").classList.contains("is-live")).toBe(
      false,
    );
  });

  it("stops watching a file the server gave up on", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    streams()[0]?.dispatchEvent(new Event("watch-error"));
    await deliver(viewer("a.ts"));
    expect(streams()[0]?.closed).toBe(true);
    expect(query(".file-viewer-live-label").textContent).toBe("static");
  });

  it("works from the picked folder when there is no session", async () => {
    page({ session: "" });
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/README.md", "preview");
    connect();
    expect(ajaxUrls()).toEqual([
      "/files/view?cwd=%2Frepo%2Fone&path=%2Frepo%2Fone%2FREADME.md&mode=preview",
    ]);
    // The watch names the folder the same way, never an empty session.
    expect(streams()[0]?.url).toBe(
      "/files/watch?path=%2Frepo%2Fone%2FREADME.md&cwd=%2Frepo%2Fone",
    );
  });

  it("opens anything that carries a path, at the mode it names", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<a href="/x" data-file-path="/repo/one/changed.ts" data-file-mode="diff"><span>changed.ts</span></a>',
    );
    const { setUpFiles } = await load();
    setUpFiles();
    expect(click(query("[data-file-path] span")).defaultPrevented).toBe(true);
    connect();
    expect(ajaxUrls()[0]).toContain(
      "path=%2Frepo%2Fone%2Fchanged.ts&mode=diff",
    );
  });

  it("closes the modal a file link sits in, so the panel is not left behind it", async () => {
    page();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<dialog id="modal" open><button type="button" data-file-path="/repo/one/reports/summary.md">Open</button></dialog>',
    );
    const { setUpFiles } = await load();
    setUpFiles();
    click(query("#modal button"));
    expect(byId("modal").hasAttribute("open")).toBe(false);
    connect();
    expect(ajaxUrls()[0]).toContain(
      "path=%2Frepo%2Fone%2Freports%2Fsummary.md",
    );
  });

  it("switches between tabs by click and closes them by button or middle click", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    openFile("/repo/one/b.ts");
    connect();
    await deliver(viewer("b.ts"));
    expect(tabs().map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
    ]);
    click(query('.file-tab[data-path="/repo/one/a.ts"] span'));
    connect();
    expect(ajaxUrls()).toHaveLength(3);
    expect(ajaxUrls()[2]).toContain("path=%2Frepo%2Fone%2Fa.ts");
    await deliver(viewer("a.ts"));
    // Closing the inactive tab leaves the viewer alone.
    click(query('.file-tab[data-path="/repo/one/b.ts"] + [data-close]'));
    expect(tabs()).toHaveLength(1);
    expect(ajaxUrls()).toHaveLength(3);
    openFile("/repo/one/c.ts");
    connect();
    await deliver(viewer("c.ts"));
    const middle = new MouseEvent("auxclick", {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    const previousWatch = streams().at(-1);
    query('.file-tab[data-path="/repo/one/c.ts"]').dispatchEvent(middle);
    connect();
    expect(middle.defaultPrevented).toBe(true);
    expect(tabs().map((tab) => tab.dataset["path"])).toEqual([
      "/repo/one/a.ts",
    ]);
    // The neighbour becomes active and is loaded again.
    expect(ajaxUrls().at(-1)).toContain("path=%2Frepo%2Fone%2Fa.ts");
    await deliver(viewer("a.ts"));
    expect(previousWatch?.closed).toBe(true);
    expect(streams().at(-1)?.url).toContain("path=%2Frepo%2Fone%2Fa.ts");
    const beforeChange = ajaxUrls().length;
    streams().at(-1)?.dispatchEvent(new Event("change"));
    expect(ajaxUrls()).toHaveLength(beforeChange + 1);
    expect(ajaxUrls().at(-1)).toContain("path=%2Frepo%2Fone%2Fa.ts");
  });

  it("roves through open files, closes to a neighbor and returns focus on the last Delete", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const opener = byId("file-panel-toggle");
    opener.focus();
    for (const name of ["a", "b", "c", "d"]) openFile(`/repo/one/${name}`);
    const check = (name: string) => {
      const tab = byId("active-file-tab");
      expect(document.activeElement).toBe(tab);
      expect(tab.dataset["path"]).toBe(`/repo/one/${name}`);
      expect(tab.getAttribute("aria-controls")).toBe("file-view");
      expect(byId("file-view").getAttribute("aria-labelledby")).toBe(tab.id);
      expect(tabs().filter((item) => item.tabIndex === 0)).toEqual([tab]);
    };
    const press = (key: string) => {
      expect(keydown(byId("active-file-tab"), key).defaultPrevented).toBe(true);
    };
    check("d");
    press("ArrowRight");
    check("a");
    press("ArrowLeft");
    check("d");
    press("Home");
    check("a");
    press("ArrowRight");
    check("b");
    press("Delete");
    check("c");
    press("End");
    check("d");
    press("Delete");
    check("c");
    press("Delete");
    check("a");
    press("Delete");
    expect(byId("file-panel").inert).toBe(true);
    expect(document.activeElement).toBe(opener);
    expect(byId("file-view").hasAttribute("aria-labelledby")).toBe(false);
  });

  it("empties the viewer and closes the panel with the last tab", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    click(query(".file-tab + [data-close]"));
    expect(tabs()).toHaveLength(0);
    expect(byId("file-tabs").hidden).toBe(true);
    expect(byId("file-view").textContent).toBe("No file open");
    expect(byId("file-panel").classList.contains("right-panel-closed")).toBe(
      true,
    );
    expect(streams()[0]?.closed).toBe(true);
  });

  it("hides and shows the panel from its buttons and drops the watch while hidden", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    click(byId("file-panel-close"));
    expect(byId("file-panel").classList.contains("right-panel-open")).toBe(
      false,
    );
    expect(byId("file-panel-toggle").title).toBe("Show file panel");
    expect(streams()[0]?.closed).toBe(true);
    click(byId("file-panel-toggle"));
    expect(byId("file-panel").classList.contains("right-panel-open")).toBe(
      true,
    );
    expect(streams()).toHaveLength(2);
    window.dispatchEvent(new Event("pagehide"));
    expect(streams()[1]?.closed).toBe(true);
  });
});

describe("recent viewer fragments", () => {
  it("restores immediately, keeps interactions on an exact match and applies new text at the latest position", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.ts");
    connect();
    await requests[0]?.respond(viewer("a.ts"));
    const body = query(".file-viewer-content");
    body.scrollTop = 137;
    body.scrollLeft = 51;
    openFile("/repo/one/b.ts");
    connect();
    await requests[1]?.respond(viewer("b.ts"));
    click(query('.file-tab[data-path="/repo/one/a.ts"]'));
    expect(query(".file-viewer-content")).toBe(body);
    expect(body.scrollTop).toBe(137);
    expect(body.scrollLeft).toBe(51);
    expect(query(".file-viewer-live-label").textContent).toBe("static");
    expect(byId("file-view").getAttribute("aria-busy")).toBe("true");
    connect();
    expect(requests).toHaveLength(3);
    const wrap = query("[data-wrap-toggle]");
    wrap.focus();
    click(wrap);
    await requests[2]?.respond(viewer("a.ts"));
    expect(document.activeElement).toBe(wrap);
    expect(body.isConnected).toBe(true);
    expect(byId("file-view").hasAttribute("aria-busy")).toBe(false);
    expect(query(".file-viewer-live-label").textContent).toBe("live");
    streams().at(-1)?.dispatchEvent(new Event("change"));
    expect(body.isConnected).toBe(true);
    body.scrollTop = 420;
    await requests[3]?.respond(viewer("a.ts").replace("line 1", "new text"));
    expect(query(".file-viewer-content").textContent).toContain("new text");
    expect(query(".file-viewer-content").scrollTop).toBe(420);
    expect(query("[data-wrap-toggle]").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it.each([403, 404, "network"])(
    "drops the displayed snapshot and cannot reuse it after %s",
    async (failure) => {
      page();
      const { openFile, setUpFiles } = await load();
      setUpFiles();
      const requests = delayedViewers();
      openFile("/repo/one/a.ts");
      connect();
      await requests[0]?.respond(viewer("a.ts"));
      openFile("/repo/one/b.ts");
      openFile("/repo/one/a.ts");
      expect(query(".file-source-view").textContent).toContain("line 1");
      connect();
      if (failure === "network") await requests[1]?.fail();
      else await requests[1]?.respond("not allowed", Number(failure));
      expect(byId("file-view").textContent).toContain("Could not load a.ts");
      openFile("/repo/one/b.ts");
      openFile("/repo/one/a.ts");
      expect(byId("file-view").textContent).toBe("Loading a.ts…");
    },
  );

  it("evicts the least recently visited of six open files and forgets closed tabs", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    for (const name of ["a", "b", "c", "d", "e", "a", "f"]) {
      openFile(`/repo/one/${name}`);
      connect();
      await requests.at(-1)?.respond(viewer(name));
    }
    openFile("/repo/one/b");
    expect(byId("file-view").textContent).toBe("Loading b…");
    openFile("/repo/one/a");
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/a");
    click(query('.file-tab[aria-selected="true"] + [data-close]'));
    expect(byId("file-view").textContent).toBe("Loading b…");
    click(query('.file-tab[aria-selected="true"] + [data-close]'));
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/c");
    openFile("/repo/one/a");
    expect(byId("file-view").textContent).toBe("Loading a…");
  });

  it("does not reuse oversized fragments, media or another mode", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    for (const [file, fragment, mode] of [
      ["large", viewer("large").replace("line 1", "x".repeat(530000))],
      ["media", viewer("media").replace("line 1", "<audio></audio>")],
      ["code", viewer("code"), "diff"],
    ] as const) {
      openFile(`/repo/one/${file}`);
      connect();
      await requests.at(-1)?.respond(fragment);
      openFile("/repo/one/other");
      openFile(`/repo/one/${file}`, mode);
      expect(byId("file-view").textContent).toBe(`Loading ${file}…`);
    }
  });
});

describe("per-tab state", () => {
  it("keeps wrap and the scroll position of each tab", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    click(query("[data-wrap-toggle]"));
    expect(query(".file-source-view").classList.contains("is-wrapped")).toBe(
      true,
    );
    expect(query("[data-wrap-toggle]").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(query("[data-wrap-toggle]").title).toBe("Disable word wrap");
    const body = query(".file-viewer-content");
    body.scrollTop = 120;
    body.dispatchEvent(new Event("scroll", { bubbles: true }));
    openFile("/repo/one/b.ts");
    connect();
    await deliver(viewer("b.ts"));
    expect(query(".file-source-view").classList.contains("is-wrapped")).toBe(
      false,
    );
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    expect(query(".file-source-view").classList.contains("is-wrapped")).toBe(
      true,
    );
    expect(query(".file-viewer-content").scrollTop).toBe(120);
  });

  it("restores the tab's state when htmx swaps the viewer itself", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    click(query("[data-wrap-toggle]"));
    // A mode button is an hx-get that swaps #file-view on its own.
    byId("file-view").innerHTML = viewer("a.ts", "diff");
    htmxEvent(byId("file-view"), "htmx:after:settle");
    expect(query(".file-source-view").classList.contains("is-wrapped")).toBe(
      true,
    );
    // The mode the server answered with is what the tab reopens at.
    openFile("/repo/one/b.ts");
    openFile("/repo/one/a.ts");
    connect();
    expect(ajaxUrls().at(-1)).toContain("mode=diff");
  });

  it("reconciles on establishment and reconnection without losing tab state or accepting stale content", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.md", "preview");
    const source = streams()[0];
    source?.dispatchEvent(new Event("connected"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.ctx.sourceElement).toBe(byId("file-view"));
    await requests[0]?.respond(
      viewer("a.md", "preview").replace("line 1", "revision B"),
    );
    expect(byId("file-view").textContent).toContain("revision B");

    query(".file-viewer-content").scrollTop = 137;
    click(query("[data-wrap-toggle]"));
    source?.dispatchEvent(new Event("error"));
    expect(query(".file-viewer-live-label").textContent).toBe("static");
    source?.dispatchEvent(new Event("connected"));
    expect(requests).toHaveLength(2);
    expect(ajaxUrls().at(-1)).toContain("mode=preview");
    expect(byId("file-view").textContent).toContain("revision B");
    // A response settling after a transport error must not claim live sync.
    source?.dispatchEvent(new Event("error"));
    await requests[1]?.respond(viewer("a.md", "preview"));
    expect(query(".file-viewer-live-label").textContent).toBe("static");
    source?.dispatchEvent(new Event("connected"));
    await requests[2]?.respond(
      viewer("a.md", "preview").replace("line 1", "revision C"),
    );
    expect(byId("file-view").textContent).toContain("revision C");
    expect(query(".file-viewer-content").scrollTop).toBe(137);
    expect(query(".file-source-view").classList.contains("is-wrapped")).toBe(
      true,
    );
    expect(query(".file-viewer-live-label").textContent).toBe("live");
    expect(streams()).toHaveLength(1);
  });

  it("ignores retired watch events and cancels a reconnect refresh when the active tab changes", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    const requests = delayedViewers();
    openFile("/repo/one/a.ts");
    connect();
    await requests[0]?.respond(viewer("a.ts"));
    const old = streams()[0];
    old?.dispatchEvent(new Event("error"));
    old?.dispatchEvent(new Event("connected"));
    expect(requests).toHaveLength(2);
    openFile("/repo/one/b.ts");
    connect();
    expect(old?.closed).toBe(true);
    expect(requests[1]?.ctx.request.signal.aborted).toBe(true);
    old?.dispatchEvent(new Event("connected"));
    old?.dispatchEvent(new Event("change"));
    expect(requests).toHaveLength(3);
    await requests[2]?.respond(viewer("b.ts"));
    await requests[1]?.respond(viewer("a.ts"));
    expect(query(".file-viewer-shell").dataset["path"]).toBe("/repo/one/b.ts");
    const current = streams()[1];
    click(byId("file-panel-close"));
    expect(current?.closed).toBe(true);
    current?.dispatchEvent(new Event("connected"));
    expect(requests).toHaveLength(3);
    click(byId("file-panel-toggle"));
    streams()[2]?.dispatchEvent(new Event("connected"));
    expect(requests).toHaveLength(4);
    await requests[3]?.respond(viewer("b.ts"));
    expect(query(".file-viewer-live-label").textContent).toBe("live");
  });

  it("reloads the viewer when the watched file changes", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/a.ts");
    connect();
    await deliver(viewer("a.ts"));
    streams()[0]?.dispatchEvent(new Event("change"));
    expect(ajaxUrls()).toHaveLength(2);
    await deliver(viewer("a.ts"));
    // Still the same file: no second stream.
    expect(streams()).toHaveLength(1);
  });
});

describe("mentioning the open file", () => {
  function select(startLine: number, endLine: number, endOffset = 1): void {
    const rows = document.querySelectorAll(".file-source-line");
    const start = rows[startLine - 1]?.firstElementChild;
    const end = rows[endLine - 1]?.firstElementChild;
    if (!start || !end) throw new Error("no such lines");
    const range = document.createRange();
    range.setStart(start, 0);
    range.setEnd(end, endOffset);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  it("inserts the relative path with the selected line range", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/src/a.ts");
    connect();
    await deliver(viewer("src/a.ts", "source", 5));
    select(2, 4);
    const press = new MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
    });
    query("[data-mention-file]").dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    click(query("[data-mention-file]"));
    expect(area().value).toBe("@src/a.ts:2-4 ");
  });

  it("does not count a row the selection only reaches the start of", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/src/a.ts");
    connect();
    await deliver(viewer("src/a.ts", "source", 5));
    select(3, 4, 0);
    click(query("[data-mention-file]"));
    expect(area().value).toBe("@src/a.ts:3 ");
  });

  it("inserts the bare path without a selection", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/src/a.ts");
    connect();
    await deliver(viewer("src/a.ts"));
    click(query("[data-mention-file]"));
    expect(area().value).toBe("@src/a.ts ");
  });
});

describe("the explorer tree", () => {
  const TREE =
    treeItem("/repo/one/src", {
      dir: true,
      children: treeItem("/repo/one/src/a.ts") + treeItem("/repo/one/src/b.ts"),
    }) + treeItem("/repo/one/README.md");

  function item(path: string): HTMLElement {
    return query(`[role="treeitem"][data-path="${path}"]`);
  }

  it("moves with the arrows, opens folders, and activates with Enter", async () => {
    page({ tree: TREE });
    const { setUpFiles } = await load();
    setUpFiles();
    const src = item("/repo/one/src");
    src.focus();
    let expanded = 0;
    src.addEventListener("expand", () => {
      expanded += 1;
    });
    expect(keydown(src, "ArrowRight").defaultPrevented).toBe(true);
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(src.querySelector<HTMLElement>("[data-children]")?.hidden).toBe(
      false,
    );
    expect(expanded).toBe(1);
    keydown(src, "ArrowRight");
    expect(document.activeElement).toBe(item("/repo/one/src/a.ts"));
    keydown(item("/repo/one/src/a.ts"), "ArrowDown");
    expect(document.activeElement).toBe(item("/repo/one/src/b.ts"));
    keydown(item("/repo/one/src/b.ts"), "ArrowLeft");
    expect(document.activeElement).toBe(src);
    keydown(src, "ArrowLeft");
    expect(src.getAttribute("aria-expanded")).toBe("false");
    keydown(src, "End");
    expect(document.activeElement).toBe(item("/repo/one/README.md"));
    keydown(item("/repo/one/README.md"), "Home");
    expect(document.activeElement).toBe(src);
    keydown(src, "ArrowDown");
    keydown(item("/repo/one/src/a.ts"), "Enter");
    connect();
    expect(ajaxUrls()[0]).toContain("path=%2Frepo%2Fone%2Fsrc%2Fa.ts");
    expect(item("/repo/one/src/a.ts").tabIndex).toBe(0);
    expect(keydown(src, "x").defaultPrevented).toBe(false);
  });

  it("opens a file from a click on its row, but not on its action", async () => {
    page({ tree: TREE });
    const { setUpFiles } = await load();
    setUpFiles();
    click(query('[data-path="/repo/one/README.md"] .file-tree-row span'));
    connect();
    expect(ajaxUrls()).toHaveLength(1);
    click(query('[data-path="/repo/one/README.md"] .file-tree-action'));
    expect(ajaxUrls()).toHaveLength(1);
    click(query('[data-path="/repo/one/src"] .file-tree-row'));
    expect(item("/repo/one/src").getAttribute("aria-expanded")).toBe("true");
    expect(ajaxUrls()).toHaveLength(1);
  });

  it("makes the first row the keyboard entry after a refresh", async () => {
    page({ tree: TREE, changes: 0 });
    const { setUpFiles } = await load();
    setUpFiles();
    htmxEvent(byId("file-tree"), "htmx:after:settle");
    expect(item("/repo/one/src").tabIndex).toBe(0);
  });
});

describe("changed files and search", () => {
  const release = "/repo/one/src/release.ts";
  async function search(files: string[]) {
    page({
      tree: treeItem("/repo/one/src", {
        dir: true,
        open: true,
        children: files.map((path) => treeItem(path)).join(""),
      }),
    });
    const { setUpFiles } = await load();
    setUpFiles();
    click(byId("explorer-search-toggle"));
    const input = field("#file-search");
    input.value = "release";
    byId("file-tree").className = "file-tree-search";
    htmxEvent(byId("file-explorer"), "htmx:after:settle");
    return input;
  }

  it("opens a sole nested file with Enter, not its expanded directory", async () => {
    const input = await search([release]);
    expect(
      keydown(input, "Enter", { isComposing: true }).defaultPrevented,
    ).toBe(false);
    expect(tabs()).toHaveLength(0);
    expect(keydown(input, "Enter").defaultPrevented).toBe(true);
    expect(tabs()[0]?.dataset["path"]).toBe(release);
    connect();
    expect(ajaxUrls()[0]).toContain("path=%2Frepo%2Fone%2Fsrc%2Frelease.ts");
  });

  it("enters matching files, keeps tree keys and clears back to search from a hit", async () => {
    const input = await search([release, "/repo/one/src/release.test.ts"]);
    keydown(input, "Enter");
    expect(tabs()).toHaveLength(0);
    const first = query('[data-name="release.ts"]');
    expect(first.tabIndex).toBe(0);
    keydown(input, "ArrowDown");
    expect(document.activeElement).toBe(first);
    keydown(first, "ArrowDown");
    const next = query('[data-name="release.test.ts"]');
    expect(document.activeElement).toBe(next);
    expect(keydown(next, "Escape").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(byId("file-tree").hasAttribute("inert")).toBe(true);
  });

  it("cannot activate stale hits while typing, even when the previous query is reissued", async () => {
    const input = await search([release]);
    type(input, "other");
    type(input, "release");
    keydown(input, "Enter");
    keydown(input, "ArrowDown");
    expect(document.activeElement).toBe(input);
    expect(tabs()).toHaveLength(0);
    expect(keydown(input, "Escape").defaultPrevented).toBe(true);
    expect(input.value).toBe("");
  });

  it("toggles the changed-files view and keeps it through a refresh", async () => {
    page({ changes: 2 });
    const { setUpFiles } = await load();
    setUpFiles();
    const toggle = byId("explorer-changes-toggle");
    click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(htmx().ajax).toHaveBeenCalledWith(
      "GET",
      "/files/explorer?session=s1&changes=1",
      {
        source: "#file-explorer",
        target: "#file-explorer",
        swap: "innerHTML settle:0ms",
      },
    );
    const body = new FormData();
    htmxEvent(byId("file-tree"), "htmx:config:request", {
      ctx: {
        target: byId("file-tree"),
        request: { action: "/files/explorer", body },
      },
    });
    expect(body.get("changes")).toBe("1");
    click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(ajaxUrls().at(-1)).toBe("/files/explorer?session=s1");
  });

  it("puts the changed files back when the search is cleared", async () => {
    page({ changes: 2 });
    const { setUpFiles } = await load();
    setUpFiles();
    click(byId("explorer-changes-toggle"));
    const body = new FormData();
    body.set("q", "");
    htmxEvent(byId("file-search"), "htmx:config:request", {
      ctx: {
        target: byId("file-tree"),
        request: { action: "/files/search?session=s1", body },
      },
    });
    expect(body.get("changes")).toBe("1");
  });

  it("hides the toggle while nothing is changed", async () => {
    page({ changes: 2 });
    const { setUpFiles } = await load();
    setUpFiles();
    const toggle = byId("explorer-changes-toggle");
    toggle.setAttribute("aria-pressed", "true");
    htmxEvent(byId("file-tree"), "htmx:after:settle");
    expect(toggle.hidden).toBe(false);
    expect(toggle.title).toBe("2 changed files");
    byId("file-tree").dataset["changes"] = "0";
    htmxEvent(byId("file-tree"), "htmx:after:settle");
    expect(toggle.hidden).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("opens the search field, and clearing it puts the tree back", async () => {
    page();
    const { setUpFiles } = await load();
    setUpFiles();
    const input = byId("file-search");
    if (!(input instanceof HTMLInputElement)) throw new Error("no input");
    let searches = 0;
    input.addEventListener("search", () => {
      searches += 1;
    });
    click(byId("explorer-search-toggle"));
    expect(byId("file-search-field").hidden).toBe(false);
    expect(document.activeElement).toBe(input);
    input.value = "read";
    expect(keydown(input, "Escape").defaultPrevented).toBe(true);
    expect(input.value).toBe("");
    expect(searches).toBe(1);
    input.value = "again";
    click(byId("explorer-search-toggle"));
    expect(byId("file-search-field").hidden).toBe(true);
    expect(input.value).toBe("");
    expect(searches).toBe(2);
  });
});

describe("media", () => {
  it("reports an image's pixels and an audio file's length", async () => {
    page();
    const { openFile, setUpFiles } = await load();
    setUpFiles();
    openFile("/repo/one/pic.png");
    connect();
    byId("file-view").innerHTML =
      '<div class="file-viewer-shell" data-path="/repo/one/pic.png" data-mode="source">' +
      '<span class="file-viewer-measured"></span><img src="data:," alt=""></div>';
    const image = query("img");
    Object.defineProperty(image, "naturalWidth", { value: 640 });
    Object.defineProperty(image, "naturalHeight", { value: 480 });
    Object.defineProperty(image, "complete", { value: true });
    htmxEvent(byId("file-view"), "htmx:after:settle");
    await flush();
    expect(query(".file-viewer-measured").textContent).toBe("640 × 480");

    byId("file-view").innerHTML =
      '<div class="file-viewer-shell" data-path="/repo/one/song.mp3" data-mode="source">' +
      '<span class="file-viewer-measured"></span><audio></audio></div>';
    const audio = query("audio");
    Object.defineProperty(audio, "duration", { value: 125.4 });
    Object.defineProperty(audio, "readyState", { value: 1 });
    htmxEvent(byId("file-view"), "htmx:after:settle");
    expect(query(".file-viewer-measured").textContent).toBe("2:05");
  });
});
