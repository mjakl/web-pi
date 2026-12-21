import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { lastAssistantText, userMessageText } from "./session-entries.ts";
import { preview } from "./transcript.ts";

export type ConversationBranch = {
  /** Null for the reader's position, which need not be a tip. */
  target: string | null;
  title: string;
  context: string;
};

type Path = {
  id: string | null;
  first: string;
  latest: string;
  after: string;
  answer?: SessionEntry;
};

/**
 * Walk the full tree once, not the paged transcript or capped rail. Start a
 * new label at each fork so even nested siblings name their own decision.
 */
export function conversationBranches(
  entries: readonly SessionEntry[],
  current: string | null,
): ConversationBranch[] {
  const children = new Map<string | null, SessionEntry[]>();
  const ids = new Set<string>();
  for (const entry of entries) {
    // Repeated parents would enqueue their entire subtree for every copy.
    if (ids.has(entry.id))
      throw new Error(
        "Cannot list branches: conversation has duplicate entry IDs.",
      );
    ids.add(entry.id);
    const group = children.get(entry.parentId) ?? [];
    group.push(entry);
    children.set(entry.parentId, group);
  }
  const tips: ConversationBranch[] = [];
  let position: ConversationBranch = {
    target: null,
    title: "Start of conversation",
    context: "Before the first message",
  };
  const labels = new Map<
    string,
    { row: ConversationBranch; answer?: SessionEntry }[]
  >();
  const pending: Path[] = [{ id: null, first: "", latest: "", after: "" }];
  for (const path of pending) {
    const siblings = children.get(path.id) ?? [];
    for (const entry of siblings) {
      const fork = siblings.length > 1 || path.id === current;
      const prompt = preview(userMessageText(entry) ?? "", 96);
      const first = fork ? prompt : path.first || prompt;
      const latest = prompt || path.latest;
      const after = fork ? path.latest : path.after;
      const answer =
        entry.type === "message" && entry.message.role === "assistant"
          ? entry
          : fork
            ? undefined
            : path.answer;
      if (children.has(entry.id)) {
        pending.push({ id: entry.id, first, latest, after, answer });
        if (entry.id === current)
          position = {
            target: null,
            title: latest || "Earlier position",
            context: "Before later messages",
          };
        continue;
      }
      const title = first || reply(answer) || "Branch without a prompt";
      const context =
        first && latest !== first
          ? `Latest: ${latest}`
          : after
            ? `After: ${after}`
            : "From the start";
      const row = {
        target: entry.id === current ? null : entry.id,
        title,
        context,
      };
      if (row.target === null) position = row;
      else tips.push(row);
      const key = JSON.stringify([title, context]);
      const same = labels.get(key) ?? [];
      same.push({ row, answer });
      labels.set(key, same);
    }
  }
  // Number before promoting Current, so identical siblings keep their names.
  for (const group of labels.values()) {
    if (group.length < 2) continue;
    for (const [index, { row, answer }] of group.entries()) {
      const text = reply(answer);
      const detail =
        text && text !== row.title ? `Reply: ${text}` : row.context;
      row.context = `Option ${String(index + 1)} · ${detail}`;
    }
  }
  return [position, ...tips];
}

function reply(entry?: SessionEntry): string {
  return entry ? preview(lastAssistantText([entry]) ?? "", 64) : "";
}
