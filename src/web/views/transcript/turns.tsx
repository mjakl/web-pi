import type { LiveStatus } from "@core/ports";
import { activityCounts, activitySummary } from "@core/activity";
import type { AssistantItem, TranscriptItem } from "@core/transcript";
import {
  activityLabel,
  groupTurns,
  transcriptRows,
  timestampedEntries,
  type Turn,
} from "@core/turns";
import { ProcessChevronIcon } from "@web/views/icons";
import { AssistantMessage, WrittenFiles } from "./assistant.tsx";
import { Bash, Compacting, Compaction, Note } from "./notes.tsx";
import { type ItemActions, itemKey, toolKey, Markdown } from "./shared.tsx";
import { UserMessage } from "./user.tsx";

// One item of any kind, and the turns a settled transcript groups them
// into: the process disclosure, the answer, the sentinel that pages
// backwards, and the running turn with its activity line.

export function Item({
  item,
  actions,
  starrable,
  written,
}: {
  item: TranscriptItem;
  actions?: ItemActions;
  /** False hides even stored stars; undefined keeps existing bookmarks editable. */
  starrable?: boolean;
  written?: string[];
}) {
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} actions={actions} />;
    case "assistant":
      return (
        <AssistantMessage
          item={item}
          actions={actions}
          starrable={starrable}
          written={written}
        />
      );
    case "compaction":
      return <Compaction item={item} actions={actions} />;
    case "branch_summary":
      return (
        <div id={`entry-${item.entryId}`} class="transcript-branch-summary">
          <div class="transcript-branch-intro">
            The conversation briefly explored another branch and returned with
            this summary:
          </div>
          <Markdown
            source={item.summary}
            actions={actions}
            variant="markdown-assistant-message"
          />
        </div>
      );
    case "note":
      return <Note item={item} actions={actions} />;
    default:
      return <Bash item={item} actions={actions} />;
  }
}

function Activity({
  items,
  actions,
}: {
  items: AssistantItem[];
  actions?: ItemActions;
}) {
  const first = items[0];
  if (!first) return null;
  const block = first.blocks[0];
  if (block?.kind !== "tool" && block?.kind !== "thinking") return null;
  const key =
    block.kind === "tool"
      ? toolKey(first, block.call.id)
      : `thinking-${itemKey(first)}-${String(block.index)}`;
  const counts = activityCounts(items);
  const summary = activitySummary([counts]);
  return (
    <details
      id={`process-${key}`}
      class="transcript-details process-details"
      data-activity={JSON.stringify(counts)}
    >
      <summary class="process-summary">
        <span class="process-chevron">
          <ProcessChevronIcon />
        </span>
        <span class="process-label">{summary.label}</span>
        <span class="process-failures">{summary.failures}</span>
        <span class="process-duration">{summary.duration}</span>
      </summary>
      <div class="process-body">
        {items.map((item) => (
          <Item item={item} actions={actions} starrable={false} />
        ))}
      </div>
    </details>
  );
}

/** Live fragments and pages use the same grouping, even without the prompt. */
function Rows({
  items,
  actions,
  turn,
}: {
  items: TranscriptItem[];
  actions?: ItemActions;
  turn?: Turn;
}) {
  return (
    <>
      {transcriptRows(items, actions?.live).map((row) => {
        if (row.kind === "activity")
          return <Activity items={row.items} actions={actions} />;
        const { item } = row;
        const answer =
          item.kind === "assistant" &&
          !item.fragment &&
          item.entryId === turn?.answerId;
        return (
          <Item
            item={item}
            actions={actions}
            starrable={answer ? true : undefined}
            written={answer ? turn?.written : undefined}
          />
        );
      })}
    </>
  );
}

function TurnView({ turn, actions }: { turn: Turn; actions?: ItemActions }) {
  const first = turn.boundary ?? turn.items[0];
  return (
    <section
      id={first ? `turn-${itemKey(first)}` : undefined}
      class="turn"
      data-continued={turn.boundary ? undefined : ""}
    >
      {turn.boundary ? <Item item={turn.boundary} actions={actions} /> : null}
      <Rows items={turn.items} turn={turn} actions={actions} />
      {turn.answerId === undefined ? (
        <WrittenFiles files={turn.written} actions={actions} />
      ) : null}
    </section>
  );
}

export function Items({
  items,
  actions,
}: {
  items: TranscriptItem[];
  actions?: ItemActions;
}) {
  if (actions?.live) return <Rows items={items} actions={actions} />;
  const withTimes: ItemActions | undefined = actions
    ? { ...actions, timestamps: timestampedEntries(items) }
    : undefined;
  return (
    <>
      {groupTurns(items, actions?.cwd ?? "").map((turn) => (
        <TurnView turn={turn} actions={withTimes} />
      ))}
    </>
  );
}

/**
 * The sentinel above the oldest message on the page. Scrolling it into view
 * swaps it for the previous page, which carries the next sentinel.
 */
export function LoadEarlier({
  sessionId,
  before,
  leaf,
}: {
  sessionId: string;
  before: string;
  leaf?: string;
}) {
  const query = new URLSearchParams({ before });
  if (leaf !== undefined) query.set("leaf", leaf);
  return (
    <div
      id={`history-before-${before}`}
      class="chat-load-earlier load-earlier"
      hx-get={`/sessions/${sessionId}/earlier?${query.toString()}`}
      hx-trigger="intersect once"
      hx-target="this"
      hx-swap="outerHTML"
    >
      Scroll up to load earlier messages
    </div>
  );
}

/**
 * The leading items of a running turn that will not change again, which a
 * session stream sends only once: everything before the first item still in
 * flight (the partial message, a running shell command, or a message waiting
 * for tool results). A message that failed or was stopped waits for nothing:
 * Pi runs none of its tool calls. None while the turn is not running: it
 * renders grouped.
 */
export function finishedItems(
  items: TranscriptItem[],
  status: LiveStatus | null,
): TranscriptItem[] | undefined {
  if (status?.running !== true && status?.bashRunning !== true) return;
  const inFlight = items.findIndex(
    (item) =>
      item.entryId === "partial" ||
      (item.kind === "bash" && item.pending) ||
      (item.kind === "assistant" &&
        item.stopReason !== "error" &&
        item.stopReason !== "aborted" &&
        item.blocks.some(
          (block) => block.kind === "tool" && block.call.result === undefined,
        )),
  );
  return inFlight === -1 ? items : items.slice(0, inFlight);
}

/**
 * The running turn: its activity and messages, plus the line that says what the
 * session is doing between visible updates. While it runs, the
 * finished messages precede `#turn-live`, so a stream can send them once and
 * morph only that element. `from` leaves out the finished messages a stream
 * already sent.
 */
export function TurnFragment({
  items,
  actions,
  status,
  from = 0,
}: {
  items: TranscriptItem[];
  actions: ItemActions;
  status: LiveStatus | null;
  from?: number;
}) {
  const compacting = status?.compacting === true;
  const onlyTool = status?.tools.length === 1 ? status.tools[0] : undefined;
  // A pending subagent's header already shows its activity, even collapsed.
  // Keep the footer when other work is running or no matching card is visible.
  const cardCoversActivity =
    status?.running === true &&
    !status.bashRunning &&
    actions.inspectionOnly !== true &&
    onlyTool?.name === "subagent" &&
    items.some(
      (item) =>
        item.kind === "assistant" &&
        item.blocks.some(
          (block) =>
            block.kind === "tool" &&
            block.call.id === onlyTool.id &&
            block.call.subagent !== undefined &&
            block.call.result === undefined,
        ),
    );
  const label =
    status && !compacting && !cardCoversActivity
      ? activityLabel(status, items.at(-1))
      : null;
  const finished = finishedItems(items, status);
  const progress = Object.fromEntries(
    (status?.tools ?? [])
      .filter((tool) => tool.progress !== undefined)
      .map((tool) => [tool.id, tool.progress ?? ""]),
  );
  const subagentLive = Object.fromEntries(
    (status?.tools ?? []).flatMap((tool) =>
      tool.subagent === undefined ? [] : [[tool.id, tool.subagent] as const],
    ),
  );
  const turnActions: ItemActions = {
    ...actions,
    ...(finished ? { live: true } : {}),
    ...(Object.keys(subagentLive).length > 0 ? { subagentLive } : {}),
    ...(Object.keys(progress).length > 0 ? { progress } : {}),
    ...(status?.running === true ? { streaming: true } : {}),
  };
  const activity = compacting ? (
    <Compacting />
  ) : label === null ? null : (
    <div id="turn-activity" class="chat-activity" role="status">
      <span class="chat-activity-label" title={label}>
        {label}
      </span>
    </div>
  );
  if (!finished)
    return (
      <>
        <Items items={items} actions={turnActions} />
        {activity}
      </>
    );
  // The finished messages get an element of their own: htmx's morph processes
  // the ones it moves out of #turn-live only inside a new element, and a tool
  // card that just completed needs that to fetch its body.
  return (
    <>
      {from < finished.length ? (
        <div class="turn-finished">
          <Items items={finished.slice(from)} actions={turnActions} />
        </div>
      ) : null}
      <div id="turn-live">
        <Items items={items.slice(finished.length)} actions={turnActions} />
        {activity}
      </div>
    </>
  );
}
