import { ansiToHtml, statusLine, stripAnsi } from "@core/ansi";
import type { ExtensionWidget, LiveStatus } from "@core/ports";
import { raw } from "hono/html";
import { ProcessesIcon, WidgetPlacementIcon } from "./icons.tsx";

// pi-web's ExtensionStatusBar and ExtensionWidgets: the strip under the
// composer, with one status line and a 108px trigger per widget, at most one
// panel open. Extensions write for a terminal, so every string here goes
// through the ANSI converter, which escapes as it goes.

/** A widget with two or three lines is small enough to show unasked. */
const DEFAULT_EXPANDED_LINES = 3;

function placementLabel(widget: ExtensionWidget): string {
  return widget.placement === "belowEditor"
    ? "Below editor widget"
    : "Above editor widget";
}

function Trigger({
  widget,
  index,
  expanded,
  updated,
}: {
  widget: ExtensionWidget;
  index: number;
  expanded: boolean;
  updated: boolean;
}) {
  const lines = widget.lines.length;
  const label = `${placementLabel(widget)}: ${widget.key}, ${String(lines)} ${lines === 1 ? "line" : "lines"}`;
  const classes = `extension-widget-trigger${updated ? " is-updating" : ""}`;
  const body = (
    <>
      <span class="extension-widget-placement" aria-hidden="true">
        <WidgetPlacementIcon
          placement={widget.placement === "belowEditor" ? "below" : "above"}
        />
      </span>
      <span class="extension-widget-key">{widget.key}</span>
    </>
  );
  // A widget with no lines has nothing to open, so pi-web renders a plain div.
  return lines === 0 ? (
    <div
      class={classes}
      aria-label={label}
      title={`${widget.key} - ${placementLabel(widget)}`}
    >
      {body}
    </div>
  ) : (
    <button
      type="button"
      id={`widget-trigger-${String(index)}`}
      class={classes}
      aria-controls={`widget-panel-${String(index)}`}
      aria-expanded={expanded ? "true" : "false"}
      aria-label={label}
      title={`${widget.key} - ${placementLabel(widget)} - ${expanded ? "Collapse" : "Expand"}`}
      data-widget={widget.key}
    >
      {body}
    </button>
  );
}

/**
 * The strip itself, always rendered: it is the element the session stream
 * swaps, and pi-web's mobile rules key on it being a child of the composer.
 * Empty, it carries no class, so `[hidden]` alone keeps it out of the way.
 */
export function ShelfBody({
  status,
  sessionId,
  updated,
}: {
  status: LiveStatus | null;
  sessionId?: string | undefined;
  updated?: readonly string[];
}) {
  const { processes: running = "", ...statuses } = status?.statuses ?? {};
  // pi-processes reports its running count as a status. With the integration
  // on, that text is the button for the dialog `/ps` opens; otherwise it is
  // one more status.
  const processes =
    status?.integrations.processes === true && sessionId !== undefined
      ? stripAnsi(running).trim()
      : "";
  const line = statusLine(
    processes === "" ? (status?.statuses ?? {}) : statuses,
  );
  const label = [processes, stripAnsi(line)].filter(Boolean).join(" · ");
  const widgets = status?.widgets ?? [];
  if (label === "" && widgets.length === 0) {
    return <div id="shelf" hidden />;
  }
  const changed = new Set(updated ?? []);
  // pi-web keeps the open panel in React state. The server re-renders this
  // strip only when an extension changed something, so the choice is made
  // here and the client bundle carries it across those re-renders.
  const expanded = widgets.find(
    (widget) =>
      widget.lines.length >= 2 && widget.lines.length <= DEFAULT_EXPANDED_LINES,
  )?.key;
  return (
    <div
      id="shelf"
      class={`extension-status-shelf${widgets.length > 0 ? " has-widgets" : ""}${label === "" ? "" : " has-status"}`}
    >
      {widgets.length === 0 ? null : (
        <>
          <div class="extension-widget-panels" hidden={expanded === undefined}>
            {widgets.map((widget, index) =>
              widget.lines.length === 0 ? null : (
                <section
                  id={`widget-panel-${String(index)}`}
                  class="extension-widget-panel"
                  aria-labelledby={`widget-trigger-${String(index)}`}
                  hidden={widget.key !== expanded}
                >
                  <div class="extension-widget-panel-heading">{widget.key}</div>
                  <pre class="extension-widget-content">
                    {raw(ansiToHtml(widget.lines.join("\n")))}
                  </pre>
                </section>
              ),
            )}
          </div>
          <div
            class="extension-widget-triggers"
            role="group"
            aria-label="Extension widgets"
          >
            {widgets.map((widget, index) => (
              <Trigger
                widget={widget}
                index={index}
                expanded={widget.key === expanded}
                updated={changed.has(widget.key)}
              />
            ))}
          </div>
        </>
      )}
      {label === "" ? null : (
        <div
          class="extension-status-line"
          role="status"
          title={label}
          aria-label={label}
        >
          {processes === "" ? null : (
            // The id lets focus find the button again after the stream
            // replaces the shelf.
            <button
              type="button"
              id="processes-open"
              class="extension-processes-button"
              title="Background processes"
              aria-label={`Background processes: ${processes}`}
              aria-haspopup="dialog"
              hx-get={`/sessions/${sessionId ?? ""}/processes`}
              hx-target="#dialogs"
              hx-swap="innerHTML"
            >
              <ProcessesIcon size={11} />
              {processes}
            </button>
          )}
          {line === "" ? null : (
            <span class="extension-status-text">{raw(ansiToHtml(line))}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** What the shelf currently shows, so the stream only re-sends real changes. */
export function shelfSignature(status: LiveStatus | null): string {
  if (!status) return "";
  return JSON.stringify([
    status.statuses,
    status.widgets,
    status.integrations.processes,
  ]);
}

/** Widget keys whose lines differ from the previous render. */
export function changedWidgets(
  previous: Map<string, string>,
  status: LiveStatus | null,
): string[] {
  const changed: string[] = [];
  for (const widget of status?.widgets ?? []) {
    const lines = widget.lines.join("\n");
    if (previous.has(widget.key) && previous.get(widget.key) !== lines) {
      changed.push(widget.key);
    }
    previous.set(widget.key, lines);
  }
  const keys = new Set((status?.widgets ?? []).map((widget) => widget.key));
  for (const key of [...previous.keys()]) {
    if (!keys.has(key)) previous.delete(key);
  }
  return changed;
}

export function Shelf({
  status,
  sessionId,
}: {
  status: LiveStatus | null;
  sessionId?: string | undefined;
}) {
  return <ShelfBody status={status} sessionId={sessionId} />;
}
