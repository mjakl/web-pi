import type { AssistantItem, ToolCallView } from "./transcript.ts";
import { isEditToolName, isReadToolName, isWriteToolName } from "./turns.ts";

export function toolFailed(call: ToolCallView): boolean {
  return (
    call.result?.isError === true ||
    call.process?.success === false ||
    call.subagent?.failed === true ||
    call.subagent?.runs?.some((run) => run.status === "failed") === true
  );
}

export function activityCounts(items: AssistantItem[]) {
  const counts = {
    reads: 0,
    edits: 0,
    writes: 0,
    commands: 0,
    other: 0,
    failed: 0,
    seconds: 0,
  };
  for (const item of items) {
    // Parallel calls share a start time; do not sum overlapping durations.
    let thinking = 0,
      running = 0;
    for (const block of item.blocks) {
      if (block.kind === "thinking")
        thinking = Math.max(thinking, block.seconds ?? 0);
      if (block.kind !== "tool") continue;
      const { call } = block;
      if (toolFailed(call)) counts.failed++;
      running = Math.max(running, call.result?.seconds ?? 0);
      if (!call.result) counts.other++;
      else if (isReadToolName(call.name)) counts.reads++;
      else if (isEditToolName(call.name)) counts.edits++;
      else if (isWriteToolName(call.name)) counts.writes++;
      else if (call.name === "bash") counts.commands++;
      else counts.other++;
    }
    counts.seconds += thinking + running;
  }
  return counts;
}
export type ActivityCounts = ReturnType<typeof activityCounts>;

export function activitySummary(groups: ActivityCounts[]) {
  const total = (key: keyof ActivityCounts) =>
    groups.reduce((sum, group) => sum + group[key], 0);
  // Count operations, not distinct files: a retry can touch the same path,
  // and a failed edit is not evidence that a file was changed.
  const label = (n: number, noun: string) =>
    n ? `${String(n)} ${noun}${n === 1 ? "" : "s"}` : "";
  const labels = [
    label(total("reads"), "read"),
    label(total("edits"), "edit"),
    label(total("writes"), "write"),
    label(total("commands"), "command"),
    label(total("other"), "tool call"),
  ];
  const failed = total("failed");
  const seconds = total("seconds");
  return {
    label: labels.filter(Boolean).join(" · ") || "Thinking",
    failures: failed ? ` · ${String(failed)} failed` : "",
    duration: seconds ? ` · ${String(seconds)}s` : "",
  };
}
