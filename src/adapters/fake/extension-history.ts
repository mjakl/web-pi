import type { SlashCommand } from "@core/composer";
import type { ProcessUpdateView } from "@core/processes";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { assistantEntry } from "./index.ts";

export const PROCESS_COMMAND: SlashCommand = {
  name: "ps",
  description: "Open the process overlay",
  source: "extension",
  processDialog: true,
};

// Stored extension examples shared by the screenshot fixture and web tests.
export type ToolExample = {
  id: string;
  name: string;
  arguments: JsonObject;
  text: string;
  details?: JsonValue;
  isError?: boolean;
};

export type ProcessNotice = ProcessUpdateView & { content: string };

/** One assistant call block, its results and any automatic completion notices. */
export function extensionHistory(
  id: string,
  parentId: string | null,
  tools: ToolExample[],
  notices: ProcessNotice[] = [],
): SessionEntry[] {
  const calls = assistantEntry(id, parentId, "", 5200);
  if (calls.type !== "message" || calls.message.role !== "assistant")
    throw new Error("Expected assistant");
  calls.message.stopReason = "toolUse";
  calls.message.content = tools.map(({ id, name, arguments: args }) => ({
    type: "toolCall",
    id,
    name,
    arguments: args,
  }));
  const entries: SessionEntry[] = [calls];
  const parent = () => entries.at(-1)?.id ?? null;
  const { timestamp } = calls;
  for (const tool of tools) {
    entries.push({
      type: "message",
      id: `${tool.id}-result`,
      parentId: parent(),
      timestamp,
      message: {
        role: "toolResult",
        toolCallId: tool.id,
        toolName: tool.name,
        content: [{ type: "text", text: tool.text }],
        isError: tool.isError ?? false,
        timestamp: Date.parse(timestamp),
        details: tool.details,
      },
    });
  }
  for (const { content, ...details } of notices) {
    entries.push({
      type: "custom_message",
      id: `update-${details.processId}`,
      parentId: parent(),
      timestamp,
      customType: "pi-processes:update",
      display: true,
      content,
      details,
    });
  }
  return entries;
}

/** The call has the full command. The returned process has only a preview. */
export function processStart(
  callId: string,
  proc: {
    id: string;
    name: string;
    pid: number;
    command: string;
    startTime: number;
    log: string;
    completionSummaryFile?: string;
  },
): ToolExample {
  const { log, completionSummaryFile, ...preview } = proc;
  const { name, command, id, pid, startTime } = preview;
  const message = `Started "${name}" (${id}, PID: ${String(pid)})`;
  const time = new Date(startTime).toISOString().slice(0, 19).replace("T", " ");
  const line = command.replaceAll("\n", " ");
  return {
    id: callId,
    name: "process",
    arguments: {
      action: "start",
      name,
      command,
      ...(completionSummaryFile ? { completionSummaryFile } : {}),
    },
    text: `${message}\nStarted at: ${time}\nLog: ${log}\nYou will be notified automatically when it ends. Normally, if no independent work remains, give a short status update and end your turn; the process continues in the background. For explicit run-to-completion work, use process wait instead.`,
    details: {
      action: "start",
      success: true,
      message,
      process: {
        ...preview,
        command: line.length > 192 ? `${line.slice(0, 189)}...` : line,
        endTime: null,
        status: "running",
        exitCode: null,
        success: null,
      },
    },
  };
}
