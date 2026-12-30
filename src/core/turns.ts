import { resolveUnder } from "./path-access.ts";
import type { LiveStatus } from "./ports.ts";
import type {
  AssistantBlock,
  AssistantItem,
  TranscriptItem,
} from "./transcript.ts";

// How a settled transcript is grouped for reading, and what the live turn
// says while it runs. Both are pure rules over projected items.

/** Entries shown on first load; the rest arrives when the reader scrolls up. */
export const PAGE_SIZE = 50;

/** A user message, a compaction, or a branch summary starts a new turn. */
export function isTurnBoundary(item: TranscriptItem): boolean {
  return (
    item.kind === "user" ||
    item.kind === "compaction" ||
    item.kind === "branch_summary"
  );
}

/**
 * Pi's own tools are plain `write` and `edit`, but MCP servers expose the same
 * operations under prefixed or namespaced names.
 */
export function isWriteToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "write" ||
    lower.startsWith("write_") ||
    lower.endsWith(".write") ||
    lower.endsWith("_write")
  );
}

export function isEditToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "edit" ||
    lower.startsWith("edit_") ||
    lower.endsWith(".edit") ||
    lower.endsWith("_edit") ||
    lower.includes("str_replace") ||
    lower.includes("replace_editor")
  );
}

export function isReadToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "read" ||
    lower.startsWith("read_") ||
    lower.endsWith(".read") ||
    lower.endsWith("_read")
  );
}

/**
 * The absolute file a read, write, or edit call names, by Pi's rule: one
 * leading `@` is dropped, and a `~` path is left alone because only Pi's
 * process knows the home folder it meant. The transcript turns it into a
 * link into the file panel; anything else keeps its plain preview.
 */
export function toolFilePath(
  call: { name: string; arguments: unknown },
  cwd = "",
): string | undefined {
  if (
    !isReadToolName(call.name) &&
    !isWriteToolName(call.name) &&
    !isEditToolName(call.name)
  ) {
    return undefined;
  }
  const args = call.arguments;
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const reported = record["file_path"] ?? record["path"];
  if (typeof reported !== "string") return undefined;
  const path = reported.startsWith("@") ? reported.slice(1) : reported;
  if (path === "" || path.startsWith("~")) return undefined;
  // A pattern or a glob is not a file; a path is what the panel can open.
  return /[*?]/.test(path) ? undefined : resolveUnder(cwd, path);
}

/**
 * The files a turn actually wrote: only write/edit calls whose result came
 * back without an error, in first-seen order. A path the answer merely
 * mentions is no evidence that anything was written, so prose is never read.
 */
export function writtenFiles(
  items: readonly TranscriptItem[],
  cwd = "",
): string[] {
  const files: string[] = [];
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    for (const block of item.blocks) {
      if (block.kind !== "tool") continue;
      const { call } = block;
      if (!isWriteToolName(call.name) && !isEditToolName(call.name)) continue;
      if (!call.result || call.result.isError) continue;
      const path = toolFilePath(call, cwd);
      if (path !== undefined && !files.includes(path)) files.push(path);
    }
  }
  return files;
}

export type Turn = {
  boundary?: TranscriptItem;
  items: TranscriptItem[];
  /** Star and change list belong to the last visible reply, not the last tool. */
  answerId?: string;
  written: string[];
};

function isAnswerBlock(block: AssistantBlock): boolean {
  return block.kind === "text" || block.kind === "image";
}

function isEmptyBlock(block: AssistantBlock): boolean {
  if (block.kind === "text") return block.text.trim() === "";
  if (block.kind === "thinking")
    return !block.deferred && block.text.trim() === "";
  return false;
}

function buildTurn(
  boundary: TranscriptItem | undefined,
  rest: readonly TranscriptItem[],
  cwd: string,
): Turn {
  const items = rest.map((item) =>
    item.kind === "assistant"
      ? { ...item, blocks: item.blocks.filter((block) => !isEmptyBlock(block)) }
      : item,
  );
  const answer = items.findLast(
    (item) => item.kind === "assistant" && item.blocks.some(isAnswerBlock),
  );
  return {
    ...(boundary ? { boundary } : {}),
    items,
    ...(answer ? { answerId: answer.entryId } : {}),
    written: boundary ? writtenFiles(items, cwd) : [],
  };
}

export type TranscriptRow =
  | { kind: "visible"; item: TranscriptItem }
  | { kind: "activity"; items: AssistantItem[] };

/** A message can alternate between prose and work several times. Split at
 * those boundaries only; the last prose owns the entry anchor and metadata.
 * Do not turn a provider failure or a stop into a hidden tool failure. */
export function transcriptRows(
  items: readonly TranscriptItem[],
  live = false,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  for (const item of items) {
    if (item.kind !== "assistant") {
      rows.push({ kind: "visible", item });
      continue;
    }
    const parts: { activity: boolean; blocks: AssistantBlock[] }[] = [];
    for (const block of item.blocks) {
      if (isEmptyBlock(block)) continue;
      const runningAgent =
        live &&
        block.kind === "tool" &&
        block.call.subagent !== undefined &&
        !block.call.result &&
        item.stopReason !== "aborted" &&
        item.stopReason !== "error";
      const activity = !isAnswerBlock(block) && !runningAgent;
      const last = parts.at(-1);
      if (last?.activity === activity) last.blocks.push(block);
      else parts.push({ activity, blocks: [block] });
    }
    const failed =
      item.errorMessage !== undefined ||
      item.stopReason === "aborted" ||
      item.stopReason === "error";
    if (failed && parts.at(-1)?.activity !== false)
      parts.push({ activity: false, blocks: [] });
    const main =
      parts.findLast((part) => part.blocks.some(isAnswerBlock)) ??
      parts.findLast((part) => !part.activity) ??
      parts[0];
    for (const [index, part] of parts.entries()) {
      const slice: AssistantItem = { ...item, blocks: part.blocks };
      if (part !== main) {
        slice.fragment = `part-${String(index)}`;
        delete slice.usage;
      }
      if (failed && part !== parts.at(-1)) {
        delete slice.errorMessage;
        slice.stopReason = "interrupted";
      }
      if (!part.activity) {
        rows.push({ kind: "visible", item: slice });
        continue;
      }
      const previous = rows.at(-1);
      if (previous?.kind === "activity") previous.items.push(slice);
      else rows.push({ kind: "activity", items: [slice] });
    }
  }
  return rows;
}

/**
 * Group a settled transcript for answer actions and written files.
 * `cwd` resolves the paths tools reported relative to the folder they ran in.
 */
export function groupTurns(items: readonly TranscriptItem[], cwd = ""): Turn[] {
  const turns: Turn[] = [];
  let boundary: TranscriptItem | undefined;
  let rest: TranscriptItem[] = [];
  let started = false;
  for (const item of items) {
    if (isTurnBoundary(item)) {
      if (started || rest.length > 0)
        turns.push(buildTurn(boundary, rest, cwd));
      boundary = item;
      rest = [];
      started = true;
      continue;
    }
    rest.push(item);
  }
  if (started || rest.length > 0) turns.push(buildTurn(boundary, rest, cwd));
  return turns;
}

/**
 * Which answers carry a visible time: the last one before every question, and
 * the last one of the conversation. Timestamps everywhere are noise.
 */
export function timestampedEntries(
  items: readonly TranscriptItem[],
): Set<string> {
  const marked = new Set<string>();
  let pending: string | undefined;
  for (const item of items) {
    if (item.kind === "assistant") pending = item.entryId;
    else if (item.kind === "user" && pending !== undefined) {
      marked.add(pending);
      pending = undefined;
    }
  }
  if (pending !== undefined) marked.add(pending);
  return marked;
}

/** A bounded seek, or the next chunk between a seek and the loaded tail. */
export type HistoryWindow = { anchor: string; align: "around" | "start" };

/**
 * The window of a branch a page shows. `before` pages backwards from an entry
 * already on screen, `through` widens the page until a target entry is in it.
 * The page is the plain tail pi-web asks for (`SESSION_TAIL_DEFAULT`), counted
 * in session entries: one card can stand for several of them (a tool call and
 * its result), so counting cards would put twice pi-web's history on screen.
 * `groupTurns` renders a page that opens mid-turn, so nothing is snapped back
 * to a turn boundary — a session whose last question is thousands of entries
 * back is one turn, and snapping put the whole of it on screen.
 */
export function pageItems<T extends { entryId: string }>(
  items: readonly T[],
  options: {
    /** Reconcile only entries after this settled cursor; empty means root. */
    after?: string;
    before?: string;
    through?: string;
    window?: HistoryWindow;
    /** The branch's entry ids, root first, for counting the tail in entries. */
    entryIds?: readonly string[];
  } = {},
): {
  items: T[];
  hasMore: boolean;
  nextId?: string;
  oldestId: string | undefined;
  reset: boolean;
} {
  let reset = false;
  if (options.after !== undefined) {
    const ids = options.entryIds ?? items.map((item) => item.entryId);
    const cursor = options.after === "" ? -1 : ids.indexOf(options.after);
    reset = options.after !== "" && cursor === -1;
    if (!reset) {
      const missing = new Set(ids.slice(cursor + 1));
      const page = items.filter((item) => missing.has(item.entryId));
      return { items: page, hasMore: false, oldestId: page[0]?.entryId, reset };
    }
    // A rewrite removed the delivered cursor. Return a fresh bounded page,
    // explicitly marked for replacement, never append the new branch to it.
  }
  let end = items.length;
  if (options.before !== undefined) {
    const index = items.findIndex((item) => item.entryId === options.before);
    if (index === -1) throw new RangeError("Unknown entry for this branch");
    end = index;
  }
  if (options.window) {
    const { anchor, align } = options.window;
    const index = items.findIndex((item) => item.entryId === anchor);
    if (index < 0 || index >= end)
      throw new RangeError("Unknown entry for this branch");
    // Count raw entries just like normal pages. A hidden run may be longer
    // than a page; never let it push the requested visible card out.
    const ids = options.entryIds ?? items.map((item) => item.entryId);
    const at = ids.indexOf(anchor);
    if (at < 0) throw new RangeError("Unknown entry for this branch");
    const floor =
      align === "start" ? at : Math.max(0, at - Math.floor(PAGE_SIZE / 3));
    const range = new Set(ids.slice(floor, floor + PAGE_SIZE));
    let start = index,
      stop = index + 1;
    while (start > 0 && range.has(items[start - 1]?.entryId ?? "")) start--;
    while (stop < end && range.has(items[stop]?.entryId ?? "")) stop++;
    const page = items.slice(start, stop);
    return {
      items: page,
      oldestId: page[0]?.entryId,
      hasMore: start > 0,
      reset,
      ...(stop < end ? { nextId: items[stop]?.entryId } : {}),
    };
  }
  let start = Math.max(0, end - PAGE_SIZE);
  if (options.entryIds !== undefined && end > 0) {
    const rank = new Map(options.entryIds.map((id, index) => [id, index]));
    const last = rank.get(items[end - 1]?.entryId ?? "");
    if (last !== undefined) {
      const floor = last - PAGE_SIZE + 1;
      start = end;
      while (
        start > 0 &&
        (rank.get(items[start - 1]?.entryId ?? "") ?? 0) >= floor
      ) {
        start -= 1;
      }
    }
  }
  if (options.through !== undefined) {
    const index = items.findIndex((item) => item.entryId === options.through);
    if (index === -1 || index >= end) {
      throw new RangeError("Unknown entry for this branch");
    }
    start = Math.min(start, index);
  }
  const page = items.slice(start, end);
  return {
    items: page,
    hasMore: start > 0,
    oldestId: page[0]?.entryId,
    reset,
  };
}

/** Keep a single label through silent tool calls and the gaps between them.
 * A visible reply, running subagent card or terminal error speaks for itself. */
export function activityLabel(
  status: Pick<LiveStatus, "running" | "bashRunning" | "tools">,
  last?: TranscriptItem,
): string | null {
  if (status.bashRunning) return "Running command...";
  if (
    status.running &&
    !status.tools.some(
      (tool) => tool.name === "subagent" || Boolean(tool.progress),
    )
  ) {
    if (
      last?.kind === "assistant" &&
      transcriptRows([last], true).at(-1)?.kind === "visible"
    )
      return null;
    return "Working";
  }
  const names = status.tools.map((tool) => tool.name);
  if (names.length === 0) return null;
  if (names.length === 1) {
    const only = status.tools[0];
    if (!only) return null;
    return only.progress
      ? `Running ${only.name}... ${only.progress}`
      : `Running ${only.name}...`;
  }
  if (names.length <= 3) return `Running ${names.join(", ")}...`;
  return `Running ${names.slice(0, 2).join(", ")} (+${String(names.length - 2)})...`;
}
