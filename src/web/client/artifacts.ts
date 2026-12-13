import { artifactDocument } from "./artifact-document.ts";
import { setUpRegion } from "./lifecycle.ts";
import { showToast } from "./toasts.ts";

// `html-ui` answers. The server sends each one as a code block holding its
// escaped source (views/transcript/artifact.tsx), and that is all this page
// ever parses of it. Once the reader can see the block, the runtime turns the
// source into a self-contained document for a sandboxed frame: scripts, an
// opaque origin, nothing else. The page listens to the frame for one thing,
// how tall it wants to be, and says nothing back.

const HEIGHT_MESSAGE = "web-pi:artifact-height";
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 1200;
const DOWNLOAD_NAME = "visualization.html";
/** Long enough for the browser to have started saving the Blob. */
const REVOKE_MS = 10_000;
/** Refused outright, whatever the document inside asks for. */
const PERMISSIONS = [
  "accelerometer",
  "autoplay",
  "camera",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "encrypted-media",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "publickey-credentials-get",
  "screen-wake-lock",
  "usb",
  "xr-spatial-tracking",
]
  .map((feature) => `${feature} 'none'`)
  .join("; ");

/** The frames created here: no other window's messages count. */
const owned = new WeakSet<HTMLIFrameElement>();
/** Each host's latest start; one that resolves after a newer one is dropped. */
const starts = new WeakMap<HTMLElement, object>();

function sourceOf(host: HTMLElement): string {
  return host.querySelector("code")?.textContent ?? "";
}

function actionOf(host: HTMLElement, name: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-artifact-action="${name}"]`);
}

/**
 * The theme a document is built in. A running frame keeps the one it started
 * with, because telling it otherwise means reloading it and losing what the
 * reader did; Restart and Download use the current one.
 */
function dark(): boolean {
  return document.documentElement.classList.contains("dark");
}

function show(
  host: HTMLElement,
  state: "running" | "failed",
  content: HTMLElement,
): void {
  host.dataset["artifact"] = state;
  // From here the frame and the reader's toggles are the browser's: a morph
  // that matched this host would put the server's idle markup back.
  host.setAttribute("hx-morph-skip", "");
  host.querySelector(".artifact-stage")?.replaceChildren(content);
  for (const button of host.querySelectorAll<HTMLElement>(
    "[data-artifact-action]",
  )) {
    button.hidden =
      state === "failed" && button.dataset["artifactAction"] !== "restart";
  }
  const source = host.querySelector("pre");
  if (source)
    source.hidden =
      state === "running" &&
      actionOf(host, "source")?.getAttribute("aria-pressed") !== "true";
}

/** Back to the code block, with a line saying why and Restart to try again. */
function stop(host: HTMLElement, message: string): void {
  starts.delete(host);
  const status = document.createElement("p");
  status.className = "artifact-status";
  status.textContent = message;
  show(host, "failed", status);
  const expanded = host.querySelector<HTMLElement>(".artifact-window[popover]");
  expanded?.hidePopover();
}

async function start(host: HTMLElement): Promise<void> {
  const run = {};
  starts.set(host, run);
  let html: string;
  try {
    html = await artifactDocument(sourceOf(host), dark());
  } catch {
    if (starts.get(host) === run)
      stop(host, "This visualization could not start. Its source is below.");
    return;
  }
  if (starts.get(host) !== run || !host.isConnected) return;
  const frame = document.createElement("iframe");
  frame.className = "artifact-frame";
  frame.title = "Visualization";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("allow", PERMISSIONS);
  frame.srcdoc = html;
  let loaded = false;
  frame.addEventListener("load", () => {
    // The first load is the document above. A later one means the frame left
    // it: a script navigated, or the browser reloaded a frame it had to move.
    // Either way what it holds now is not the answer's running document.
    if (loaded && frame.isConnected)
      stop(host, "This visualization stopped. Restart it to run it again.");
    loaded = true;
  });
  owned.add(frame);
  // Expanding promotes this same element to the top layer, so the frame
  // inside is never moved in the document, which would reload it.
  host.querySelector(".artifact-window")?.setAttribute("popover", "auto");
  show(host, "running", frame);
}

async function download(host: HTMLElement): Promise<void> {
  let html: string;
  try {
    html = await artifactDocument(sourceOf(host), dark());
  } catch {
    showToast("The visualization could not be prepared for download.");
    return;
  }
  // Not `text/html`: a browser that opened this URL instead of saving it
  // would otherwise render the answer's markup in this page's origin.
  const url = URL.createObjectURL(
    new Blob([html], { type: "application/octet-stream" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = DOWNLOAD_NAME;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, REVOKE_MS);
}

function act(host: HTMLElement, button: HTMLElement): void {
  switch (button.dataset["artifactAction"]) {
    case "restart":
      void start(host);
      break;
    case "source": {
      // Beside the frame, not instead of it: the visualization keeps running.
      const shown = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(shown));
      const source = host.querySelector("pre");
      if (source) source.hidden = !shown;
      break;
    }
    case "expand":
      host
        .querySelector<HTMLElement>(".artifact-window[popover]")
        ?.togglePopover();
      break;
    case "download":
      void download(host);
      break;
    default:
  }
}

/** The one thing a frame may tell the page: a height, kept within bounds. */
function resize(event: MessageEvent): void {
  const data: unknown = event.data;
  if (
    event.source === null ||
    event.origin !== "null" ||
    typeof data !== "object" ||
    data === null
  )
    return;
  const { type, height, ...rest } = data as Record<string, unknown>;
  if (
    type !== HEIGHT_MESSAGE ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    Object.keys(rest).length > 0
  )
    return;
  for (const frame of document.querySelectorAll<HTMLIFrameElement>(
    "iframe.artifact-frame",
  )) {
    if (!owned.has(frame) || frame.contentWindow !== event.source) continue;
    const bounded = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height));
    frame.style.setProperty(
      "--artifact-height",
      `${String(Math.ceil(bounded))}px`,
    );
    return;
  }
}

export function setUpArtifacts(): void {
  // History is not started until it is on screen; a collapsed disclosure is
  // not on screen either.
  const seen = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting || !(target instanceof HTMLElement)) continue;
      seen.unobserve(target);
      if (target.dataset["artifact"] === "") void start(target);
    }
  });
  window.addEventListener("message", resize);
  setUpRegion("[data-artifact]", (host, signal) => {
    host.addEventListener(
      "click",
      (event) => {
        const button =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-artifact-action]")
            : null;
        if (button) act(host, button);
      },
      { signal },
    );
    // Runs before the window joins or leaves the top layer: the host keeps
    // its place in the transcript while its window covers the page.
    host.querySelector(".artifact-window")?.addEventListener(
      "beforetoggle",
      (event) => {
        const open = (event as ToggleEvent).newState === "open";
        host.style.minHeight = open ? `${String(host.offsetHeight)}px` : "";
        const label = open
          ? "Close expanded visualization"
          : "Expand visualization";
        const expand = actionOf(host, "expand");
        expand?.setAttribute("aria-label", label);
        expand?.setAttribute("title", label);
      },
      { signal },
    );
    // A host mounted again after an ancestor was reprocessed is already
    // running or stopped, and stays as it is.
    if (host.dataset["artifact"] !== "") return;
    seen.observe(host);
    signal.addEventListener(
      "abort",
      () => {
        seen.unobserve(host);
      },
      { once: true },
    );
  });
}
