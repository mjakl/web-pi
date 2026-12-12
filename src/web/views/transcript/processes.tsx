import { linkifyPlainText } from "@core/linkify";
import { resolveUnder } from "@core/path-access";
import type { SessionProcess } from "@core/session-entries";
import type { ProcessToolView, ProcessUpdateView } from "@core/transcript";
import { ConfigButton } from "@web/views/ConfigControls";
import { CardChevronIcon, FileIcon } from "@web/views/icons";
import { raw } from "hono/html";

// pi-processes: what its tool card and end-of-process note add to the plain
// ones, and the dialog behind `/ps` and the shelf button. Everything here is
// read from the transcript, so it is history: only the extension's own status
// text says what is running now.

type Recorded = {
  status: string;
  exitCode: number | null;
  success: boolean | null;
};

/**
 * What a record can honestly say. A process last recorded as running may
 * have ended since, and an exit nobody reported the result of is not a
 * failure.
 */
function recorded({ status, exitCode, success }: Recorded): [string, string] {
  if (status === "killed") return ["warn", "terminated"];
  if (status === "running") return ["neutral", "last seen running"];
  if (status !== "exited") return ["neutral", "unknown"];
  if (success === true) return ["ok", "completed"];
  if (success === false)
    return ["error", `exited (${String(exitCode ?? "?")})`];
  return [
    "neutral",
    exitCode === null ? "exited" : `exited (${String(exitCode)})`,
  ];
}

function ProcessStatus({ of }: { of: Recorded }) {
  const [tone, text] = recorded(of);
  return <span class={`tool-badge is-${tone}`}>{text}</span>;
}

/** The report a process writes when it ends, opened in the file panel. */
function CompletionSummary({ path, cwd }: { path: string; cwd: string }) {
  // The extension resolves a relative path against the session's folder.
  const file = resolveUnder(cwd, path);
  return (
    <button
      type="button"
      class="written-file"
      data-file-path={file}
      title={file}
    >
      <FileIcon name={file} />
      <span>Open completion summary</span>
    </button>
  );
}

/** The header of a `process` call: the action, its target and how a wait ended. */
export function processPreview(view: ProcessToolView): string {
  const target = view.process?.name ?? view.name ?? view.id;
  return [
    view.action,
    target === undefined ? "" : `"${target}"`,
    view.action === "wait" && view.until ? `until ${view.until}` : "",
    view.wait
      ? `→ ${view.wait.reason} (${String(view.wait.waitedSeconds)}s)`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Between a `process` call's arguments and its result. */
export function ProcessToolExtension({
  view,
  cwd,
}: {
  view: ProcessToolView;
  cwd: string;
}) {
  if (view.completionSummaryFile === undefined) return <></>;
  return (
    <div class="tool-extension">
      <CompletionSummary path={view.completionSummaryFile} cwd={cwd} />
    </div>
  );
}

/** A `pi-processes:update` note's header, in place of its type and preview. */
export function ProcessUpdateSummary({
  update,
}: {
  update: ProcessUpdateView;
}) {
  return (
    <>
      <span class="note-type">{update.processName}</span>
      <ProcessStatus of={update} />
      <span class="tool-meta">{update.runtime}</span>
    </>
  );
}

function ProcessRow({ proc, cwd }: { proc: SessionProcess; cwd: string }) {
  const output = proc.recentOutput?.join("\n") ?? "";
  return (
    <details class="transcript-details note-card">
      <summary class="note-header">
        <span class="note-type">{proc.name}</span>
        <ProcessStatus of={proc} />
        <span class="tool-meta">{proc.runtime}</span>
        <span class="card-chevron">
          <CardChevronIcon />
        </span>
      </summary>
      <div class="process-record">
        <div class="tool-meta">
          {proc.id}
          {proc.pid === undefined ? "" : ` · PID ${String(proc.pid)}`}
        </div>
        {proc.command === "" ? null : (
          <pre class="process-text">{proc.command}</pre>
        )}
        {proc.completionSummaryFile === undefined ? null : (
          <CompletionSummary path={proc.completionSummaryFile} cwd={cwd} />
        )}
        {output === "" ? null : (
          <>
            <div class="tool-meta">Recent output</div>
            <pre class="process-text">
              {raw(linkifyPlainText(output, { filePaths: true }))}
            </pre>
          </>
        )}
      </div>
    </details>
  );
}

/**
 * The dialog `/ps` and the shelf button open. `count` is the extension's own
 * running count, present only while the session is live; the rows never add
 * up to one.
 */
export function ProcessesDialog({
  sessionId,
  cwd,
  processes,
  count,
}: {
  sessionId: string;
  cwd: string;
  processes: SessionProcess[];
  count?: string | undefined;
}) {
  return (
    <dialog
      class="extension-dialog"
      aria-labelledby="processes-title"
      data-modal
      data-backdrop-close
      open
    >
      {/* Refresh swaps the panel, not the dialog: the modal stays open and
          closing it still returns focus to whatever opened it. */}
      <section
        id="processes-panel"
        class="extension-dialog-panel process-panel"
      >
        <div class="extension-dialog-heading">
          <h2 id="processes-title" class="extension-dialog-title">
            Background processes{" "}
            {count === undefined ? null : (
              <span class="tool-badge is-accent">{count}</span>
            )}
          </h2>
          <div class="extension-dialog-timeout">
            from this conversation's history; status as last recorded
          </div>
        </div>
        <div class="extension-dialog-body is-scrollable">
          {processes.length === 0 ? (
            <div class="extension-dialog-message">
              No background processes are recorded in this conversation.
            </div>
          ) : (
            <div class="process-list">
              {processes.map((proc) => (
                <ProcessRow proc={proc} cwd={cwd} />
              ))}
            </div>
          )}
        </div>
        <div class="dialog-actions extension-dialog-actions">
          <form method="dialog">
            <ConfigButton type="submit">Close</ConfigButton>
          </form>
          <ConfigButton
            id="processes-refresh"
            hx-get={`/sessions/${sessionId}/processes`}
            hx-select="#processes-panel"
            hx-target="#processes-panel"
            hx-swap="outerHTML"
          >
            Refresh
          </ConfigButton>
        </div>
      </section>
    </dialog>
  );
}
