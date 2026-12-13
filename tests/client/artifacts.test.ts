import type { AssistantItem } from "@core/transcript";
import { Item } from "@web/views/Items";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, htmxEvent, mount, query, render } from "./helpers.ts";

// A visualization's life in the page: started when seen, framed in a sandbox,
// heard only for its height, and back to its source whenever it cannot run.

const runtime = vi.hoisted(() => ({
  artifactDocument: vi.fn<(source: string, dark: boolean) => Promise<string>>(),
}));
vi.mock("@web/client/artifact-document", () => runtime);

const HOSTILE = `<script>document.title = "ran"</script><img src=x onerror="alert(1)">`;

/** The observer the module creates, driven by hand: happy-dom has no layout. */
let observed: Set<Element>;
let report: (target: Element, isIntersecting: boolean) => void;
class FakeIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    // The module never reads the observer its callback is handed.
    const observer: Partial<IntersectionObserver> = {};
    report = (target, isIntersecting) => {
      const entry: Partial<IntersectionObserverEntry> = {
        isIntersecting,
        target,
      };
      callback(
        [entry as IntersectionObserverEntry],
        observer as IntersectionObserver,
      );
    };
  }
  observe(target: Element): void {
    observed.add(target);
  }
  unobserve(target: Element): void {
    observed.delete(target);
  }
}

beforeEach(() => {
  observed = new Set();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  runtime.artifactDocument.mockReset();
  runtime.artifactDocument.mockImplementation((source, dark) =>
    Promise.resolve(
      `<!doctype html><!--${dark ? "dark" : "light"}-->${source}`,
    ),
  );
});

function answer(entryId: string, ...sources: string[]): string {
  const item: AssistantItem = {
    kind: "assistant",
    entryId,
    model: "fake-model",
    provider: "fake",
    blocks: [
      {
        kind: "text",
        text: sources
          .map((source) => `\`\`\`html-ui\n${source}\n\`\`\``)
          .join("\n\ntext between\n\n"),
      },
    ],
    stopReason: "stop",
    timestamp: "2026-01-05T13:09:00.000Z",
  };
  return render(
    Item({
      item,
      actions: { sessionId: "s1", cwd: "/repo", starred: new Set() },
    }),
  );
}

async function load(markup = answer("a1", HOSTILE)): Promise<void> {
  mount(
    `<main data-session-id="s1"><div id="log"><div id="messages">${markup}</div><div id="turn"></div></div><div id="toasts"></div></main>`,
  );
  const { setUpTranscript } = await import("@web/client/transcript");
  setUpTranscript();
}

/** Scrolls a host into view, as far as the module can tell. */
async function reveal(host: Element): Promise<void> {
  if (observed.has(host)) report(host, true);
  await flush();
}

function hosts(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-artifact]")];
}

function frameOf(host: Element): HTMLIFrameElement {
  const frame = host.querySelector("iframe");
  if (!frame) throw new Error("No frame in the host");
  return frame;
}

function action(host: Element, name: string): HTMLElement {
  const button = host.querySelector<HTMLElement>(
    `[data-artifact-action="${name}"]`,
  );
  if (!button) throw new Error(`No ${name} action`);
  return button;
}

async function started(markup?: string): Promise<HTMLElement> {
  await load(markup);
  const host = query("[data-artifact]");
  await reveal(host);
  return host;
}

function say(
  frame: HTMLIFrameElement | null,
  data: unknown,
  origin = "null",
): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data,
      origin,
      source: frame?.contentWindow ?? null,
    }),
  );
}

const height = (frame: HTMLIFrameElement) =>
  frame.style.getPropertyValue("--artifact-height");

describe("starting a visualization", () => {
  it("waits until the host is on screen, then frames the runtime's document", async () => {
    await load();
    const host = query("[data-artifact]");
    expect(observed.has(host)).toBe(true);
    await flush();
    expect(runtime.artifactDocument).not.toHaveBeenCalled();
    expect(host.querySelector("iframe")).toBeNull();
    // A host that is observed but not on screen stays idle.
    report(host, false);
    await flush();
    expect(runtime.artifactDocument).not.toHaveBeenCalled();

    await reveal(host);
    expect(runtime.artifactDocument).toHaveBeenCalledExactlyOnceWith(
      HOSTILE,
      false,
    );
    const frame = frameOf(host);
    expect(frame.srcdoc).toBe(`<!doctype html><!--light-->${HOSTILE}`);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.hasAttribute("src")).toBe(false);
    const allow = (frame.getAttribute("allow") ?? "").split("; ");
    expect(allow).toContain("camera 'none'");
    expect(allow).toContain("microphone 'none'");
    expect(allow).toContain("geolocation 'none'");
    expect(allow).toContain("display-capture 'none'");
    expect(allow.every((entry) => entry.endsWith(" 'none'"))).toBe(true);
    expect(frame.title).toBe("Visualization");

    expect(host.dataset["artifact"]).toBe("running");
    expect(host.hasAttribute("hx-morph-skip")).toBe(true);
    expect(observed.has(host)).toBe(false);
    expect(query("pre").hidden).toBe(true);
    expect(
      [...host.querySelectorAll("button")].every((button) => !button.hidden),
    ).toBe(true);
  });

  it("never parses the source in the page itself", async () => {
    const host = await started();
    // One frame, and the source only as text: nothing of it became elements.
    expect(document.querySelectorAll("script, img")).toHaveLength(0);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(host.querySelector("code")?.textContent).toBe(HOSTILE);
    click(action(host, "source"));
    click(action(host, "restart"));
    await flush();
    expect(document.querySelectorAll("script, img")).toHaveLength(0);
    expect(document.title).toBe("");
  });

  it("builds the document in the page's current theme", async () => {
    document.documentElement.classList.add("dark");
    const host = await started();
    expect(runtime.artifactDocument).toHaveBeenLastCalledWith(HOSTILE, true);
    expect(frameOf(host).srcdoc).toContain("<!--dark-->");
  });

  it("runs several visualizations independently", async () => {
    await load(
      answer("a1", "<b>one</b>", "<b>two</b>") + answer("a2", "<b>three</b>"),
    );
    const [first, second, third] = hosts();
    if (!first || !second || !third) throw new Error("Expected three hosts");
    expect(new Set(hosts().map((host) => host.id)).size).toBe(3);
    await reveal(second);
    expect(first.querySelector("iframe")).toBeNull();
    expect(third.querySelector("iframe")).toBeNull();
    expect(frameOf(second).srcdoc).toContain("<b>two</b>");
    await reveal(first);
    await reveal(third);
    expect(frameOf(first).srcdoc).toContain("<b>one</b>");
    expect(frameOf(third).srcdoc).toContain("<b>three</b>");
    say(frameOf(third), { type: "web-pi:artifact-height", height: 300 });
    expect(height(frameOf(third))).toBe("300px");
    expect(height(frameOf(first))).toBe("");
    expect(height(frameOf(second))).toBe("");
  });

  it("shows the source, with Restart and Copy only, when the runtime fails", async () => {
    runtime.artifactDocument.mockRejectedValueOnce(new Error("no runtime"));
    const host = await started();
    expect(host.dataset["artifact"]).toBe("failed");
    expect(host.querySelector("iframe")).toBeNull();
    expect(query("pre").hidden).toBe(false);
    expect(query("code").textContent).toBe(HOSTILE);
    expect(query(".artifact-status").textContent).toBe(
      "This visualization could not start. Its source is below.",
    );
    expect(
      [...host.querySelectorAll("button")]
        .filter((button) => !button.hidden)
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Restart visualization", "Copy source"]);

    click(action(host, "restart"));
    await flush();
    expect(host.dataset["artifact"]).toBe("running");
    expect(frameOf(host).srcdoc).toContain(HOSTILE);
    expect(query("pre").hidden).toBe(true);
  });

  it("also falls back when the runtime throws instead of rejecting", async () => {
    runtime.artifactDocument.mockImplementationOnce(() => {
      throw new Error("broken runtime");
    });
    const host = await started();
    expect(host.dataset["artifact"]).toBe("failed");
    expect(query("pre").hidden).toBe(false);
  });
});

describe("a running visualization", () => {
  it("takes its height from its own frame, within bounds", async () => {
    const host = await started();
    const frame = frameOf(host);
    expect(height(frame)).toBe("");
    say(frame, { type: "web-pi:artifact-height", height: 412.2 });
    expect(height(frame)).toBe("413px");
    say(frame, { type: "web-pi:artifact-height", height: 1_000_000 });
    expect(height(frame)).toBe("1200px");
    say(frame, { type: "web-pi:artifact-height", height: -5 });
    expect(height(frame)).toBe("48px");
    say(frame, { type: "web-pi:artifact-height", height: 0 });
    expect(height(frame)).toBe("48px");
  });

  it.each<[string, unknown]>([
    ["another type", { type: "web-pi:artifact-run", height: 300 }],
    ["no type", { height: 300 }],
    [
      "a height that is not a number",
      { type: "web-pi:artifact-height", height: "300" },
    ],
    ["NaN", { type: "web-pi:artifact-height", height: Number.NaN }],
    [
      "an infinite height",
      { type: "web-pi:artifact-height", height: Infinity },
    ],
    ["a missing height", { type: "web-pi:artifact-height" }],
    [
      "anything beside the height",
      {
        type: "web-pi:artifact-height",
        height: 300,
        html: "<script></script>",
      },
    ],
    ["a string", "web-pi:artifact-height"],
    ["an array", ["web-pi:artifact-height", 300]],
    ["nothing", null],
  ])("ignores a message with %s", async (_name, data) => {
    const host = await started();
    say(frameOf(host), data);
    expect(height(frameOf(host))).toBe("");
    expect(frameOf(host).getAttribute("style")).toBeNull();
    expect(document.querySelectorAll("script")).toHaveLength(0);
  });

  it("ignores a valid height from any other window or origin", async () => {
    const host = await started();
    const frame = frameOf(host);
    const valid = { type: "web-pi:artifact-height", height: 300 };
    // The page itself, no source at all, and a frame this module did not make.
    window.dispatchEvent(
      new MessageEvent("message", {
        data: valid,
        origin: "null",
        source: window,
      }),
    );
    say(null, valid);
    const foreign = document.createElement("iframe");
    foreign.className = "artifact-frame";
    foreign.srcdoc = "<p>foreign</p>";
    document.body.append(foreign);
    say(foreign, valid);
    expect(height(foreign)).toBe("");
    // Its own frame, but no longer the sandboxed document it was given.
    say(frame, valid, "https://elsewhere.example");
    say(frame, valid, location.origin);
    expect(height(frame)).toBe("");
    say(frame, valid);
    expect(height(frame)).toBe("300px");
  });

  it("stops listening to a frame that Restart replaced", async () => {
    const host = await started();
    const old = frameOf(host);
    say(old, { type: "web-pi:artifact-height", height: 300 });
    document.documentElement.classList.add("dark");
    click(action(host, "restart"));
    await flush();
    const fresh = frameOf(host);
    expect(fresh).not.toBe(old);
    expect(old.isConnected).toBe(false);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    // A restart is a new document, in the theme the page has now.
    expect(runtime.artifactDocument).toHaveBeenLastCalledWith(HOSTILE, true);
    expect(height(fresh)).toBe("");
    say(old, { type: "web-pi:artifact-height", height: 500 });
    expect(height(fresh)).toBe("");
    expect(height(old)).toBe("300px");
  });

  it("keeps only the latest of two overlapping starts", async () => {
    const pending: ((html: string) => void)[] = [];
    runtime.artifactDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const host = await started();
    click(action(host, "restart"));
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]?.("<p>second</p>");
    await flush();
    pending[0]?.("<p>first</p>");
    await flush();
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(frameOf(host).srcdoc).toBe("<p>second</p>");
  });

  it("toggles the source beside the frame without replacing it", async () => {
    const host = await started();
    const frame = frameOf(host);
    const source = action(host, "source");
    expect(source.getAttribute("aria-pressed")).toBe("false");
    click(source);
    expect(source.getAttribute("aria-pressed")).toBe("true");
    expect(query("pre").hidden).toBe(false);
    expect(frameOf(host)).toBe(frame);
    // The reader's choice survives a restart.
    click(action(host, "restart"));
    await flush();
    expect(query("pre").hidden).toBe(false);
    click(source);
    expect(source.getAttribute("aria-pressed")).toBe("false");
    expect(query("pre").hidden).toBe(true);
    expect(host.dataset["artifact"]).toBe("running");
  });

  it("expands the same window and frame over the page, and back", async () => {
    const host = await started();
    const frame = frameOf(host);
    const panel = query(".artifact-window");
    const expand = action(host, "expand");
    expect(panel.getAttribute("popover")).toBe("auto");
    Object.defineProperty(host, "offsetHeight", { value: 233 });

    click(expand);
    expect(panel.hasAttribute("data-fake-popover-open")).toBe(true);
    expect(expand.getAttribute("aria-label")).toBe(
      "Close expanded visualization",
    );
    expect(expand.title).toBe("Close expanded visualization");
    // The host holds the transcript's layout while its window is on top.
    expect(host.style.minHeight).toBe("233px");
    expect(frameOf(host)).toBe(frame);
    expect(frame.parentElement?.closest(".artifact-window")).toBe(panel);

    // Escape and light dismissal close the popover without a click here.
    panel.hidePopover();
    expect(expand.getAttribute("aria-label")).toBe("Expand visualization");
    expect(host.style.minHeight).toBe("");
    expect(frameOf(host)).toBe(frame);

    click(expand);
    click(expand);
    expect(panel.hasAttribute("data-fake-popover-open")).toBe(false);
    expect(runtime.artifactDocument).toHaveBeenCalledOnce();
  });

  it("stops and shows the source when the frame loads a second document", async () => {
    const host = await started();
    const frame = frameOf(host);
    click(action(host, "expand"));
    frame.dispatchEvent(new Event("load"));
    expect(host.dataset["artifact"]).toBe("running");
    frame.dispatchEvent(new Event("load"));
    expect(host.dataset["artifact"]).toBe("failed");
    expect(host.querySelector("iframe")).toBeNull();
    expect(
      query(".artifact-window").hasAttribute("data-fake-popover-open"),
    ).toBe(false);
    expect(query(".artifact-status").textContent).toBe(
      "This visualization stopped. Restart it to run it again.",
    );
    expect(query("pre").hidden).toBe(false);
    expect(action(host, "expand").hidden).toBe(true);
    expect(action(host, "restart").hidden).toBe(false);
    // The frame it was is no longer heard.
    say(frame, { type: "web-pi:artifact-height", height: 300 });
    expect(height(frame)).toBe("");
  });

  it("downloads the standalone HTML as bytes rather than a renderable page URL", async () => {
    const host = await started();
    const blobs: Blob[] = [];
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob) => {
        blobs.push(blob as Blob);
        return "blob:visualization";
      });
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const links: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      links.push(this);
    });
    document.documentElement.classList.add("dark");
    click(action(host, "download"));
    await flush();
    expect(runtime.artifactDocument).toHaveBeenLastCalledWith(HOSTILE, true);
    expect(create).toHaveBeenCalledOnce();
    expect(blobs[0]?.type).toBe("application/octet-stream");
    expect(await blobs[0]?.text()).toBe(`<!doctype html><!--dark-->${HOSTILE}`);
    expect(links).toHaveLength(1);
    expect(links[0]?.download).toBe("visualization.html");
    expect(links[0]?.getAttribute("href")).toBe("blob:visualization");
    expect(links[0]?.isConnected).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:visualization");
    // Downloading leaves the running frame alone.
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(host.dataset["artifact"]).toBe("running");
  });

  it("reports a download the runtime could not prepare", async () => {
    const host = await started();
    const create = vi.spyOn(URL, "createObjectURL");
    runtime.artifactDocument.mockRejectedValueOnce(new Error("no runtime"));
    click(action(host, "download"));
    await flush();
    expect(create).not.toHaveBeenCalled();
    expect(query("#toasts").textContent).toContain(
      "The visualization could not be prepared for download.",
    );
    expect(host.dataset["artifact"]).toBe("running");
  });

  it("copies the source with the code block's own button, in every state", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    await load();
    const host = query("[data-artifact]");
    const copy = query("[data-copy-code]");
    click(copy);
    await flush();
    expect(write).toHaveBeenLastCalledWith(HOSTILE);
    expect(copy.dataset["copied"]).toBe("1");
    // The icon and both labels are still there for the next click.
    expect(copy.querySelector("[data-copy-idle] svg")).not.toBeNull();
    expect(copy.querySelector("[data-copy-done]")?.textContent).toBe("Copied");
    vi.advanceTimersByTime(1500);
    expect(copy.dataset["copied"]).toBeUndefined();
    await reveal(host);
    click(copy);
    await flush();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(HOSTILE);
  });
});

describe("visualizations across page updates", () => {
  it("starts hosts a swap adds, and leaves running ones alone", async () => {
    const host = await started();
    const frame = frameOf(host);
    query("#messages").insertAdjacentHTML(
      "beforeend",
      answer("a2", "<b>new</b>"),
    );
    htmxEvent(query("#entry-a2"), "htmx:after:process");
    const added = query("#artifact-a2-0-0");
    expect(observed.has(added)).toBe(true);
    await reveal(added);
    expect(frameOf(added).srcdoc).toContain("<b>new</b>");
    expect(frameOf(host)).toBe(frame);
    expect(runtime.artifactDocument).toHaveBeenCalledTimes(2);
  });

  it("keeps a running host as it is when its surroundings are processed again", async () => {
    const host = await started();
    const frame = frameOf(host);
    click(action(host, "source"));
    // An ancestor losing and regaining its htmx behaviour remounts the host.
    htmxEvent(query("#log"), "htmx:before:cleanup");
    htmxEvent(query("#log"), "htmx:after:process");
    await reveal(host);
    expect(observed.has(host)).toBe(false);
    expect(frameOf(host)).toBe(frame);
    expect(runtime.artifactDocument).toHaveBeenCalledOnce();
    expect(query("pre").hidden).toBe(false);
    // And its controls still work, once.
    click(action(host, "source"));
    expect(query("pre").hidden).toBe(true);
  });

  it("forgets a host that left the page before it was seen or started", async () => {
    await load();
    const host = query("[data-artifact]");
    host.remove();
    htmxEvent(query("#messages"), "htmx:after:settle");
    expect(observed.has(host)).toBe(false);

    await load();
    let resolve: (html: string) => void = () => {};
    runtime.artifactDocument.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const late = query("[data-artifact]");
    await reveal(late);
    late.remove();
    resolve("<p>late</p>");
    await flush();
    expect(late.querySelector("iframe")).toBeNull();
    expect(late.dataset["artifact"]).toBe("");
  });

  it("does not start a placeholder or an ordinary code block", async () => {
    await load(
      '<div class="markdown-code-block artifact-pending"><p class="artifact-status">Creating visualization…</p></div>' +
        '<div class="markdown-code-block"><pre class="markdown-code-body"><code>&lt;b&gt;x&lt;/b&gt;</code></pre></div>',
    );
    expect(observed.size).toBe(0);
    await flush();
    expect(runtime.artifactDocument).not.toHaveBeenCalled();
    expect(document.querySelector("iframe")).toBeNull();
  });
});
