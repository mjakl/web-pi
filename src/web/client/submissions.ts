import { isSessionId } from "@core/sessions";
import { preview } from "@core/transcript";
import { skillSelections } from "@core/skill-prompt";
import {
  COMPOSER_RECEIPTS,
  RECEIPT_TYPE,
  type SubmissionReceipt,
} from "@web/composer-submission";
import { openDraft } from "./drafts.ts";
import { requestContext } from "./htmx.ts";
import type { HtmxRequestCtx } from "htmx.org";
import { openDialog } from "./dialogs.ts";
import { openSubmittedSession } from "./navigation.ts";
import { observeAcceptedSubmission } from "./saved-session.ts";
import { showToast } from "./toasts.ts";

const CHANGED = "web-pi:submissions-changed";
const UNCONFIRMED =
  "Could not confirm submission. Check the conversation before sending again.";

type Job = {
  body: FormData;
  current(): boolean;
  unchanged(): boolean;
  focused(): boolean;
  created(id: string): void;
};
type Lane = {
  id: string | undefined;
  posting: boolean;
  waiting: Job[];
  copying: number;
  changingBranch: number;
  deleting: number;
  inFlight: number;
};
type Recovery = {
  body: FormData;
  message: string;
  label: "Failed" | "Unconfirmed" | "Branch prompt";
};
const sessions = new Map<string, Lane>();
const recoveries = new Map<string, Recovery[]>();
let outstanding = 0;
let copies = Promise.resolve();

export function hasUnsettledSubmissions(): boolean {
  return outstanding > 0 || recoveries.size > 0;
}

// A fresh composer owns its own creation. An existing session keeps the same
// lane even if the reader leaves and returns while a submission is pending.
export function submissionLane(id: string | undefined): Lane {
  const lane = (id === undefined ? undefined : sessions.get(id)) ?? {
    id,
    posting: false,
    waiting: [],
    copying: 0,
    changingBranch: 0,
    deleting: 0,
    inFlight: 0,
  };
  if (id) sessions.set(id, lane);
  return lane;
}

function changed(): void {
  document.dispatchEvent(new Event(CHANGED));
}

function recover(
  key: string,
  body: FormData,
  message: string,
  current: boolean,
  uncertain = false,
): void {
  const entries = recoveries.get(key) ?? [];
  entries.push({ body, message, label: uncertain ? "Unconfirmed" : "Failed" });
  recoveries.set(key, entries);
  if (current) showToast(message);
  changed();
}

/** Pi can return a prompt to edit even when switching to a tip. Keep the
 * reader's draft (including edits during the request) and offer both. */
export function keepBranchDraft(id: string, field: HTMLTextAreaElement): void {
  const draft = openDraft(id);
  if (
    !draft.text &&
    !draft.images.length &&
    !draft.pending &&
    !draft.skills.length
  )
    return;
  const body = new FormData();
  body.set("text", field.value);
  body.set("skills", field.dataset["restoredSkills"] ?? "[]");
  field.value = "";
  field.removeAttribute("data-restored-draft");
  field.removeAttribute("data-restored-skills");
  const message =
    "Your draft was kept. Clear or send it to restore the branch prompt.";
  recoveries.set(id, [
    ...(recoveries.get(id) ?? []),
    { body, message, label: "Branch prompt" },
  ]);
}

/** A session ID survives a rewind or branch switch; its destination does not. */
export function guardSubmissionHistory(): void {
  const changes = new WeakMap<HtmxRequestCtx, () => void>();
  document.addEventListener("htmx:before:request", (event) => {
    if (event.defaultPrevented) return;
    const ctx = requestContext(event);
    if (ctx.request?.method !== "POST" || ctx.request.signal.aborted) return;
    const path = new URL(ctx.request.action, location.href).pathname;
    const [, id, action] =
      /^\/sessions\/([^/]+)\/(rewind|navigate|delete)$/.exec(path) ?? [];
    if (!id) return;
    const lane = submissionLane(id);
    if (action === "delete") {
      const message = recoveries.has(id)
        ? "Restore or dismiss this conversation’s pending prompts before deleting it."
        : lane.inFlight || lane.copying
          ? "Wait for the pending submissions before deleting this conversation."
          : undefined;
      if (message) {
        event.preventDefault();
        showToast(message, "warning");
        return;
      }
      lane.deleting += 1;
      changes.set(ctx, () => {
        const response = ctx.response;
        // A successful delete can still leave the old form on screen while
        // HX-Location loads; that form must never dispatch another send.
        if (
          !response ||
          response.status >= 300 ||
          response.headers.get("HX-Reswap") === "none"
        )
          lane.deleting -= 1;
      });
      return;
    }
    if (
      (lane.changingBranch || lane.deleting) &&
      ctx.sourceElement.matches(".shell-branch-row")
    ) {
      event.preventDefault();
      showToast("Wait for the current history change to finish.", "warning");
      return;
    }
    if (lane.posting) {
      event.preventDefault();
      showToast(
        "Wait for the pending sends before changing conversation history.",
        "warning",
      );
      return;
    }
    lane.changingBranch += 1;
    changes.set(ctx, () => {
      lane.changingBranch -= 1;
    });
  });
  document.addEventListener("htmx:finally:request", (event) => {
    const ctx = requestContext(event);
    changes.get(ctx)?.();
    changes.delete(ctx);
  });
}

/** Recoveries travel with the draft only on a winning first-session swap. */
export function promoteRecoveries(origin: string, id: string): void {
  const entries = recoveries.get(origin);
  if (!entries) return;
  recoveries.set(id, [...entries, ...(recoveries.get(id) ?? [])]);
  recoveries.delete(origin);
  changed();
}

export function submitToSession(lane: Lane, origin: string, job: Job): void {
  if (lane.changingBranch) {
    recover(
      lane.id ?? origin,
      job.body,
      "Not sent while changing conversation history. Restore it to send again.",
      job.current(),
    );
    return;
  }
  outstanding += 1;
  lane.waiting.push(job);
  pump(lane, origin);
  changed();
}

function pump(lane: Lane, origin: string): void {
  if (lane.posting) return;
  const job = lane.waiting.shift();
  if (!job) return;
  lane.posting = true;
  lane.inFlight += 1;
  const path = lane.id ? `/sessions/${lane.id}/prompt` : "/sessions";
  const key = () => lane.id ?? origin;
  let released = false;
  function release(continueDelivery: boolean): void {
    if (released) return;
    released = true;
    lane.posting = false;
    if (continueDelivery) pump(lane, origin);
    else
      for (const waiting of lane.waiting.splice(0)) {
        outstanding -= 1;
        recover(
          key(),
          waiting.body,
          "Waiting submissions were not sent.",
          waiting.current(),
        );
      }
    changed();
  }
  void (async () => {
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { [COMPOSER_RECEIPTS]: "1", "HX-Request": "true" },
        body: job.body,
      });
      if (!response.headers.get("Content-Type")?.startsWith(RECEIPT_TYPE)) {
        // The writable-session guard can reject before the composer route runs.
        const trigger = response.headers.get("HX-Trigger");
        const message =
          trigger &&
          (JSON.parse(trigger) as { "web-pi:toast"?: { message?: string } })[
            "web-pi:toast"
          ]?.message;
        if (message) {
          recover(key(), job.body, message, job.current());
          release(!!lane.id);
          return;
        }
        throw new Error(UNCONFIRMED);
      }
      for await (const receipt of receipts(response)) {
        if ("created" in receipt && isSessionId(receipt.created) && !lane.id) {
          lane.id = receipt.created;
          sessions.set(lane.id, lane);
          job.created(lane.id);
          document.dispatchEvent(new Event("web-pi:sidebar-refresh"));
        } else if ("error" in receipt) {
          recover(key(), job.body, receipt.error, job.current());
          release(!!lane.id);
          return;
        } else if ("accepted" in receipt) {
          if (!response.ok || !lane.id) throw new Error(UNCONFIRMED);
          // Commands can finish without a turn. Still check for ownership,
          // but never leave a command waiting for a message that won't arrive.
          const text = job.body.get("text");
          observeAcceptedSubmission({
            id: lane.id,
            prompt:
              job.body.has("attachments[]") ||
              typeof text !== "string" ||
              !text.trimStart().startsWith("/"),
          });
          if (receipt.notice && job.current())
            showToast(receipt.notice, "info");
          if (receipt.dialog && job.current()) openDialog(receipt.dialog);
          if (receipt.location) {
            if (job.unchanged())
              void openSubmittedSession(receipt.location, {
                focus: job.focused(),
              });
            else showToast("Session cloned. Open it from the sidebar.", "info");
            document.dispatchEvent(new Event("web-pi:sidebar-refresh"));
          }
          release(!!lane.id);
          return;
        }
      }
      throw new Error(UNCONFIRMED);
    } catch {
      // A broken connection says nothing about whether Pi saw the request.
      // Never replay it or let waiting jobs race an unconfirmed admission.
      recover(key(), job.body, UNCONFIRMED, job.current(), true);
      release(false);
    } finally {
      outstanding -= 1;
      lane.inFlight -= 1;
    }
  })();
}

async function* receipts(
  response: Response,
): AsyncGenerator<SubmissionReceipt> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const receipt: unknown = JSON.parse(line);
        if (
          !receipt ||
          typeof receipt !== "object" ||
          ("accepted" in receipt && receipt.accepted !== true)
        )
          throw new Error(UNCONFIRMED);
        yield receipt as SubmissionReceipt;
      }
    }
  } finally {
    // The terminal receipt is authoritative even if the socket then fails.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function submitCopy(
  id: string,
  body: FormData,
  current: () => boolean,
): void {
  outstanding += 1;
  const lane = submissionLane(id);
  lane.copying += 1;
  changed();
  // Read now, but keep successive clipboard writes in the order requested.
  const lookup = fetch(`/sessions/${id}/last-assistant-text`)
    .then((response) => (response.ok ? response.text() : null))
    .catch(() => null);
  copies = copies.then(async () => {
    let failure = "Could not load the answer to copy.";
    try {
      const answer = await lookup;
      if (answer === null) throw new Error();
      if (!current()) {
        failure = "Copy cancelled after leaving the conversation.";
        throw new Error();
      }
      if (!answer) {
        failure = "No answer to copy yet.";
        throw new Error();
      }
      failure = "Could not reach the clipboard.";
      await navigator.clipboard.writeText(answer);
      if (current()) showToast("Answer copied.", "info");
    } catch {
      recover(id, body, failure, current());
    } finally {
      outstanding -= 1;
      lane.copying -= 1;
      changed();
    }
  });
}

export function watchSubmissions(
  form: HTMLElement,
  activeLane: () => Lane,
  origin: string,
  empty: () => boolean,
  restore: (body: FormData) => void,
  signal: AbortSignal,
): () => void {
  const owner = form.closest("main[data-saved-session]");
  const status = form.querySelector("#composer-sending");
  const list = form.querySelector<HTMLElement>("#composer-recovery");
  const rows = new Map<Recovery, HTMLElement>();
  function paint(): void {
    const lane = activeLane();
    if (status) {
      const waiting = lane.waiting.length;
      const label = lane.posting
        ? waiting
          ? `Sending… ${String(waiting)} waiting`
          : "Sending…"
        : lane.copying
          ? "Copying answer…"
          : owner?.hasAttribute("data-awaiting-prompt")
            ? "Updating conversation…"
            : "";
      if (status.textContent !== label) status.textContent = label;
    }
    if (!list) return;
    const keys = lane.id && lane.id !== origin ? [origin, lane.id] : [origin];
    const entries = keys.flatMap((key) => recoveries.get(key) ?? []);
    for (const [entry, row] of rows) {
      if (entries.includes(entry)) continue;
      row.remove();
      rows.delete(entry);
    }
    for (const entry of entries) {
      let row = rows.get(entry);
      if (!row) {
        row = document.createElement("div");
        row.className = "composer-queued-row";
        row.title = entry.message;
        const label = document.createElement("span");
        label.className = "composer-queued-text";
        const value = entry.body.get("text");
        const text = preview(typeof value === "string" ? value : "", 80);
        label.textContent = `${entry.label}: ${text || "attachments or skills"}`;
        const take = document.createElement("button");
        take.type = "button";
        take.className = "composer-queue-recall";
        take.textContent = "Restore";
        const dismiss = take.cloneNode() as HTMLButtonElement;
        dismiss.textContent = "Dismiss";
        function remove() {
          for (const key of keys) {
            const group = recoveries.get(key);
            const at = group?.indexOf(entry) ?? -1;
            if (!group || at < 0) continue;
            group.splice(at, 1);
            if (!group.length) recoveries.delete(key);
            break;
          }
          changed();
        }
        take.addEventListener(
          "click",
          () => {
            if (!empty()) return;
            restore(entry.body);
            remove();
          },
          { signal },
        );
        dismiss.addEventListener("click", remove, { signal });
        row.append(label, take, dismiss);
        list.append(row);
        rows.set(entry, row);
      }
      const take = row.querySelector("button");
      if (take) {
        take.disabled = !empty();
        take.title = take.disabled
          ? "Clear or send the current draft first"
          : "Restore to the composer without sending";
      }
    }
    list.hidden = entries.length === 0;
  }
  owner?.addEventListener("web-pi:saved-updated", paint, { signal });
  document.addEventListener(CHANGED, paint, { signal });
  paint();
  return paint;
}

export function capturedSkills(body: FormData) {
  const value = body.get("skills");
  return (typeof value === "string" ? skillSelections(value) : undefined) ?? [];
}
