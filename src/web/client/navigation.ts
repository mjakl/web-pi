import { COOKIE_MAX_AGE, CWD_COOKIE, SESSION_COOKIE } from "@core/cookies";
import { baseName } from "@core/file-types";
import { settingsUrl } from "@web/settings-url";
import type { Htmx, HtmxRequestCtx } from "htmx.org";
import { requestContext, swapTasks } from "./htmx.ts";
import { openDestinationDraft } from "./opening-draft.ts";
import { setUpRegion } from "./lifecycle.ts";
import { closeMobileSidebar } from "./shell.ts";
import {
  cancelSessionInputFocus,
  requestSessionInputFocus,
} from "./session-input-focus.ts";
import { keepBranchDraft } from "./submissions.ts";
import { showToast } from "./toasts.ts";

function htmx(): Htmx {
  return (globalThis as unknown as { htmx: Htmx }).htmx;
}

/** The session on screen, or "" when none is: `main` carries it. */
export function displayedSessionId(): string {
  return (
    document.querySelector<HTMLElement>("main")?.dataset["sessionId"] ?? ""
  );
}

/** The folder on screen: the open session's, or the new session's. */
export function displayedCwd(): string {
  return document.querySelector<HTMLElement>("main")?.dataset["cwd"] ?? "";
}

function displayedUrl(): string {
  const id = displayedSessionId();
  return id
    ? `/sessions/${id}`
    : `/new?cwd=${encodeURIComponent(displayedCwd())}`;
}
function sessionTarget(ctx: HtmxRequestCtx): boolean {
  return ctx.target?.id === "session-region";
}

export const OPENING_SESSION_EVENT = "web-pi:opening-session";

function openingLabel(
  url: URL,
  id: string | undefined,
  source?: Element,
): string {
  if (id) {
    const title = document
      .getElementById(`row-${id}`)
      ?.querySelector(".session-title-text")?.textContent;
    return `Opening ${title ?? id}…`;
  }
  if (url.pathname === "/new") {
    const cwd = url.searchParams.get("cwd");
    return cwd
      ? `Opening new conversation in ${baseName(cwd) || cwd}…`
      : "Opening new conversation…";
  }
  if (url.pathname.endsWith("/navigate")) {
    const title = source?.querySelector(".shell-branch-row > span")?.firstChild
      ?.textContent;
    return title ? `Switching branch: ${title}…` : "Switching branch…";
  }
  if (url.pathname.endsWith("/rewind")) return "Rewinding conversation…";
  if (url.pathname.endsWith("/delete")) return "Deleting conversation…";
  if (url.pathname === "/workspaces/validate") return "Checking folder…";
  return "Creating conversation…";
}

// Leave the sidebar, notices and extension dialogs (which may be needed to
// finish switching branches) available, not the outgoing conversation.
function setPending(url?: URL, source?: Element): void {
  const chat = document.querySelector<HTMLElement>(
    "#session-region .chat-window",
  );
  if (!chat) return;
  if (url) {
    // Blur before requesting focus for the destination; a later focusout
    // from making the editor inert would cancel that request.
    const active = document.activeElement;
    if (active instanceof HTMLElement && chat.contains(active)) active.blur();
    chat.setAttribute("aria-busy", "true");
  } else chat.removeAttribute("aria-busy");
  chat.inert = !!url;
  const id = url && /^\/sessions\/([^/]+)$/.exec(url.pathname)?.[1];
  const progress = document.querySelector<HTMLElement>(
    ".shell-navigation-progress",
  );
  const label = progress?.querySelector("span");
  if (progress && label) {
    progress.hidden = !url;
    label.textContent = url ? openingLabel(url, id, source) : "";
  }
  if (id !== chat.dataset["openingSession"]) {
    document.querySelector(".opening-draft")?.remove();
    if (id) chat.dataset["openingSession"] = id;
    else delete chat.dataset["openingSession"];
    document.dispatchEvent(new Event(OPENING_SESSION_EVENT));
  }
}

let intent = 0;

/** Release active microphone work as soon as navigation is admitted. */
export const NAVIGATION_INTENT_EVENT = "web-pi:navigation-intent";

/** Plain-fetch effects use the same admission generation as HTMX requests. */
export function navigationIntent(): number {
  return intent;
}

type SubmittedNavigation = { promote?: () => void; focus: boolean };
const submittedNavigations = new WeakMap<Event, SubmittedNavigation>();

/** A submission can open a session only while it still owns the view. */
export function openSubmittedSession(
  path: string,
  options: SubmittedNavigation,
): Promise<void> {
  const event = new Event("web-pi:submission-navigation");
  submittedNavigations.set(event, options);
  return htmx()
    .ajax("GET", path, {
      event,
      source: "#session-region",
      target: "#session-region",
      swap: "outerHTML",
      push: path,
    })
    .catch(() => {
      showToast("Could not open the conversation. Look for it in the sidebar.");
    });
}

export function setUpNavigation(): void {
  let latest: HtmxRequestCtx | undefined;
  let cancel: (() => void) | undefined;
  let focusRedirect: string | undefined;
  const admitted = new WeakMap<HtmxRequestCtx, number>();
  const navigations = new WeakSet<HtmxRequestCtx>();
  // Qualify the initial new-chat history entry by folder, before leaving it.
  if (
    ["/", "/new"].includes(location.pathname) &&
    !location.search &&
    !displayedSessionId()
  )
    history.replaceState(history.state, "", displayedUrl());

  const restores: number[] = [];
  function supersede(): void {
    closeMobileSidebar();
    intent += 1;
    document.dispatchEvent(new Event(NAVIGATION_INTENT_EVENT));
    cancelSessionInputFocus();
    focusRedirect = undefined;
    cancel?.();
    cancel = undefined;
    latest = undefined;
  }

  // Mirror the vendored HTMX history adapter. Navigation API traversals
  // that it won't intercept (especially Back from a #heading) have no
  // corresponding restore event to release the editor or drain our queue.
  const firefox = /Firefox\/(\d+)/.exec(navigator.userAgent)?.[1];
  let skippedTraversal = false;
  if (!firefox || Number(firefox) >= 159) {
    window.navigation?.addEventListener("navigate", (event) => {
      skippedTraversal =
        event.navigationType !== "traverse" ||
        event.hashChange ||
        !event.canIntercept;
    });
  }
  // HTMX defers restoration one tick after the URL changes. Protect the
  // outgoing draft now, and don't let a deferred restore undo a newer pick.
  window.addEventListener("popstate", (event) => {
    if (skippedTraversal) return;
    const state = event.state as { htmx?: boolean } | null;
    if (!state?.htmx || !document.getElementById("session-region")) return;
    supersede();
    restores.push(intent);
    setPending(new URL(location.href));
  });
  document.addEventListener("htmx:before:history:restore", (event) => {
    if (!document.getElementById("session-region")) return;
    // Several popstates can precede their timers. Only admit the last: HTMX
    // aborts the previous restore before each of these events, even on veto.
    const restore = restores.shift();
    if (restore !== intent) {
      event.preventDefault();
      return;
    }
    // Admission runs synchronously. A veto at restore, config or request
    // leaves no admitted owner to release the lock in finally:request.
    queueMicrotask(() => {
      if (restore !== intent) return;
      setPending();
      history.replaceState(history.state, "", displayedUrl());
    });
  });

  document.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(
            ".session-row a[href], a[data-session-link]",
          )
        : null;
    if (
      !link ||
      !document.getElementById("session-region") ||
      link.hasAttribute("download") ||
      (link.target && link.target !== "_self")
    )
      return;
    const url = new URL(link.href);
    if (
      url.origin !== location.origin ||
      !/^\/(?:sessions\/[^/]+|new)$/.test(url.pathname)
    )
      return;
    event.preventDefault();
    const canceled = latest !== undefined || restores.at(-1) === intent;
    supersede();
    setPending();
    if (url.pathname === `/sessions/${displayedSessionId()}` && !url.search) {
      // Back/Forward may already have changed the address, even when the
      // request we're canceling was a subsequent sidebar pick.
      if (canceled && location.pathname !== url.pathname)
        history.replaceState(history.state, "", displayedUrl());
      return;
    }
    void htmx().ajax("GET", url.pathname + url.search, {
      source: "#session-region",
      target: "#session-region",
      swap: "outerHTML",
      push: url.pathname + url.search,
    });
    openDestinationDraft(link);
  });

  document.addEventListener("htmx:config:request", (event) => {
    const ctx = requestContext(event);
    const id = displayedSessionId();
    if (sessionTarget(ctx)) {
      ctx.request.headers["HX-Target"] = "div#session-region";
      // Otherwise consecutive restores queue on body (queue first), dropping
      // the newest Back/Forward before it can supersede an earlier request.
      if (ctx.request.headers["HX-History-Restore-Request"] === "true")
        ctx.sourceElement = ctx.target;
    }
    ctx.request.headers["X-Web-Pi-Session"] = id;
    // A header cannot carry characters above U+00FF; the server decodes it.
    ctx.request.headers["X-Web-Pi-Cwd"] = encodeURIComponent(displayedCwd());
    const url = new URL(ctx.request.action, location.href);
    if (
      url.pathname.startsWith("/files/") &&
      (url.searchParams.has("session") || url.searchParams.has("cwd"))
    ) {
      url.searchParams.delete("session");
      url.searchParams.delete("cwd");
      if (id) url.searchParams.set("session", id);
      else url.searchParams.set("cwd", displayedCwd());
      ctx.request.action = url.pathname + url.search;
    }
  });
  document.addEventListener("htmx:before:request", (event) => {
    if (event.defaultPrevented) return;
    const ctx = requestContext(event);
    if (ctx.request.signal.aborted) {
      event.preventDefault();
      return;
    }
    const url = new URL(ctx.request.action, location.href);
    const createsSession = /^\/sessions\/[^/]+\/(fork|clone)$/.test(
      url.pathname,
    );
    if (
      sessionTarget(ctx) ||
      createsSession ||
      url.pathname === "/workspaces/validate" ||
      url.pathname === `/sessions/${displayedSessionId()}/delete` ||
      /^\/sessions\/[^/]+\/(rewind|navigate)$/.test(url.pathname)
    ) {
      const submission =
        ctx.sourceEvent && submittedNavigations.get(ctx.sourceEvent);
      // A first send promotes the same editor and submission lane. It must
      // still accept edits and follow-ups while its session page loads.
      setPending(submission?.promote ? undefined : url, ctx.sourceElement);
      // HX-Location continues the same opening operation, including any
      // interaction that canceled focus while session creation was loading.
      if (url.href !== focusRedirect) {
        cancelSessionInputFocus();
        if (
          (sessionTarget(ctx) || createsSession) &&
          submission?.focus !== false
        )
          requestSessionInputFocus();
      }
      focusRedirect = undefined;
      if (sessionTarget(ctx)) closeMobileSidebar();
      cancel?.();
      // Native history uses an external signal, not the normal request's
      // abort method. A navigation owns cancellation for either request shape.
      const controller = new AbortController();
      ctx.request.signal = AbortSignal.any([
        ctx.request.signal,
        controller.signal,
      ]);
      cancel = () => {
        controller.abort();
      };
      latest = ctx;
      intent += 1;
      document.dispatchEvent(new Event(NAVIGATION_INTENT_EVENT));
      navigations.add(ctx);
    }
    admitted.set(ctx, intent);
  });
  const rejectObsolete = (event: Event) => {
    // HTMX exposes parsed HX headers on its event context, but omits them
    // from the 4.0 declaration. Canceling alone still runs its finally trigger.
    const ctx = requestContext(event) as
      | (HtmxRequestCtx & { hx: Record<string, string> })
      | undefined;
    if (!ctx) return false;
    const oldMain = ctx.sourceElement?.closest("main");
    const staleIntent =
      oldMain &&
      !navigations.has(ctx) &&
      !ctx.sourceElement.hasAttribute("hx-sse:connect") &&
      (admitted.get(ctx) ?? intent) < intent;
    if (
      (navigations.has(ctx) && ctx !== latest) ||
      ctx.request?.signal?.aborted ||
      staleIntent ||
      (oldMain && !oldMain.isConnected)
    ) {
      event.preventDefault();
      // HTMX processes HX-Trigger even in its finally block after cancellation.
      ctx.hx = {};
      return true;
    }
    return false;
  };
  for (const name of [
    "htmx:before:response",
    "htmx:after:request",
    "htmx:before:swap",
  ])
    document.addEventListener(name, rejectObsolete);
  document.addEventListener("htmx:before:swap", (event) => {
    if (event.defaultPrevented) return;
    const ctx = requestContext(event);
    if (!ctx || ctx !== latest) return;
    if (document.activeElement?.matches(".opening-draft"))
      requestSessionInputFocus();
    const promote =
      ctx.sourceEvent && submittedNavigations.get(ctx.sourceEvent)?.promote;
    const path = new URL(ctx.request.action, location.href).pathname;
    if (!promote && path !== `/sessions/${displayedSessionId()}/navigate`)
      return;
    const tasks = swapTasks(event) as {
      type: string;
      fragment: DocumentFragment;
    }[];
    const task = tasks.find((task) => task.type === "main");
    const next =
      task?.fragment.querySelector<HTMLTextAreaElement>("#composer-text");
    if (!next) return;
    if (!promote) {
      if (next.hasAttribute("data-restored-draft"))
        keepBranchDraft(displayedSessionId(), next);
      return;
    }
    promote();
    // Keep the actual input and caret through the first-session handoff. The
    // surrounding form is replaced so its menus and stream get the new ID.
    next.setAttribute("hx-preserve", "");
  });
  document.addEventListener("htmx:before:response", (event) => {
    const ctx = requestContext(event);
    if (event.defaultPrevented || ctx !== latest) return;
    const locationHeader = ctx.response?.headers.get("HX-Location");
    if (!locationHeader) return;
    // Our sessionLocation route helper sends the JSON form of HX-Location.
    const destination = JSON.parse(locationHeader) as { path: string };
    focusRedirect = new URL(destination.path, location.href).href;
  });
  // A canceled body read skips after:request. Clear its already-read HX
  // headers before HTMX's finally trigger, and suppress stale form errors.
  document.addEventListener(
    "htmx:error",
    (event) => {
      if (rejectObsolete(event)) event.stopImmediatePropagation();
    },
    true,
  );
  document.addEventListener("htmx:error", (event) => {
    const ctx = requestContext(event);
    if (ctx !== latest || ctx.request.signal.aborted) return;
    cancelSessionInputFocus();
    history.replaceState(history.state, "", displayedUrl());
    showToast(
      "Could not open that conversation. Your current conversation is still here.",
    );
  });
  document.addEventListener("htmx:after:request", (event) => {
    const ctx = requestContext(event);
    if (ctx === latest && ctx.response && ctx.response.status >= 400) {
      cancelSessionInputFocus();
      event.preventDefault();
      ctx.push = false;
      ctx.replace = false;
      history.replaceState(history.state, "", displayedUrl());
      showToast(
        "Could not open that conversation. Your current conversation is still here.",
      );
    }
  });
  document.addEventListener("htmx:finally:request", (event) => {
    const ctx = requestContext(event);
    // Includes no-swap refusals and aborts, but never let an obsolete request
    // unlock its successor (including HX-Location's follow-up GET).
    if (!ctx || ctx !== latest) return;
    latest = undefined;
    cancel = undefined;
    focusRedirect = undefined;
    // A successful swap removed the outgoing chat and owns its focus.
    if (!document.querySelector("#session-region .chat-window[inert]")) return;
    setPending();
    cancelSessionInputFocus();
    if (
      ctx.request.headers["HX-History-Restore-Request"] === "true" &&
      location.pathname + location.search !== displayedUrl()
    )
      history.replaceState(history.state, "", displayedUrl());
  });
  setUpRegion("main[data-cwd]", (main) => {
    const settingsLink = document.querySelector<HTMLAnchorElement>(
      "[data-settings-link]",
    );
    if (settingsLink)
      settingsLink.href = settingsUrl(
        main.dataset["sessionId"] ?? "",
        main.dataset["cwd"] ?? "",
      );
    // Settings carries context but does not select a workspace or session.
    if (main.classList.contains("settings-page")) return;
    // Commit browser preferences only after a winning response is displayed.
    // A canceled GET therefore cannot change them through Set-Cookie headers.
    const id = main.dataset["sessionId"] ?? "";
    const maxAge = String(COOKIE_MAX_AGE);
    document.cookie = `${SESSION_COOKIE}=${encodeURIComponent(id)}; path=/; samesite=lax; max-age=${id ? maxAge : "0"}`;
    if (!id && main.dataset["cwdAvailable"] !== "false" && main.dataset["cwd"])
      document.cookie = `${CWD_COOKIE}=${encodeURIComponent(main.dataset["cwd"])}; path=/; samesite=lax; max-age=${maxAge}`;
  });
}
