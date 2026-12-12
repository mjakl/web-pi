import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { stripAnsi } from "./ansi.ts";
import type { LiveStatus } from "./ports.ts";

/** Never infer a live count from recorded starts or exits. */
export function processBadge(status: LiveStatus): string | undefined {
  return stripAnsi(status.statuses["processes"] ?? "").trim() || undefined;
}

type ProcessPreviewView = {
  id: string;
  name: string;
  pid: number;
  command: string;
  status: "running" | "exited" | "killed";
  exitCode: number | null;
  success: boolean | null;
};

export type ProcessToolView = {
  action: "start" | "wait" | "output" | "kill";
  name?: string;
  command?: string;
  id?: string;
  until?: string;
  completionSummaryFile?: string;
  success?: boolean;
  message?: string;
  process?: ProcessPreviewView;
  output?: string[];
  wait?: {
    reason: string;
    waitedSeconds: number;
  };
};

export type ProcessUpdateView = {
  processId: string;
  processName: string;
  command: string;
  status: "exited" | "killed";
  exitCode: number | null;
  success: boolean;
  runtime: string;
};

/** `unknown` means last seen running, even in a resumed live session. */
export type SessionProcess = {
  id: string;
  name: string;
  pid?: number;
  command: string;
  status: ProcessUpdateView["status"] | "unknown";
  exitCode: number | null;
  success: boolean | null;
  runtime?: string;
  recentOutput?: string[];
  completionSummaryFile?: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsedExitCode(value: string | undefined): number | null {
  const code = Number(value);
  return Number.isSafeInteger(code) ? code : null;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isProcessId(value: unknown): value is string {
  return typeof value === "string" && /^proc_\d+$/.test(value);
}

function isExitCode(value: unknown): value is number | null {
  return value === null || Number.isSafeInteger(value);
}

export function processCall(
  name: string,
  args: unknown,
): ProcessToolView | undefined {
  if (name !== "process" || !record(args)) return;
  const { action, command, id, until, completionSummaryFile } = args;
  if (action === "start") {
    if (
      !text(args["name"]) ||
      !text(command) ||
      (completionSummaryFile !== undefined && !text(completionSummaryFile))
    )
      return;
    return {
      action,
      name: args["name"].trim(),
      command,
      ...(completionSummaryFile ? { completionSummaryFile } : {}),
    };
  }
  if (!text(id)) return;
  if (action === "kill" || action === "output") return { action, id };
  if (
    action !== "wait" ||
    (until !== undefined && until !== "exit" && until !== "output")
  )
    return;
  return { action, id, ...(until ? { until } : {}) };
}

/** Tool success is not process success. Only start returns a process preview. */
export function processResult(
  call: ProcessToolView,
  details: unknown,
): ProcessToolView | undefined {
  if (!record(details) || details["action"] !== call.action) return;
  const { success, message, process, output, wait } = details;
  if (typeof success !== "boolean" || !text(message)) return;
  const result = { ...call, success, message };
  if (!success) return result;
  switch (call.action) {
    case "start": {
      if (!record(process)) return;
      const { id, name, pid, command, startTime, status, success, exitCode } =
        process;
      if (
        !isProcessId(id) ||
        !text(name) ||
        !text(command) ||
        typeof pid !== "number" ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        !Number.isFinite(startTime) ||
        !isExitCode(exitCode) ||
        (success !== null && typeof success !== "boolean") ||
        (status !== "running" && status !== "exited" && status !== "killed")
      )
        return;
      // The extension truncates and sanitizes its preview, not the arguments.
      return {
        ...result,
        process: {
          id,
          name: call.name ?? name,
          pid,
          command: call.command ?? command,
          status,
          success,
          exitCode,
        },
      };
    }
    case "output":
      if (
        Array.isArray(output) &&
        output.every((line) => typeof line === "string")
      )
        return { ...result, output };
      return;
    case "wait": {
      if (!record(wait)) return;
      const { reason, waitedSeconds } = wait;
      if (
        (reason === "exited" || reason === "timeout" || reason === "matched") &&
        typeof waitedSeconds === "number" &&
        Number.isFinite(waitedSeconds) &&
        waitedSeconds >= 0
      )
        return { ...result, wait: { reason, waitedSeconds } };
      return;
    }
    case "kill":
      if (
        /^(?:Terminated ".*" \(proc_\d+\)|Process ".*" \(proc_\d+\) already exited)$/.test(
          message,
        )
      )
        return result;
      return;
  }
}

export function processUpdate(
  customType: string,
  details: unknown,
): ProcessUpdateView | undefined {
  if (customType !== "pi-processes:update" || !record(details)) return;
  const {
    processId,
    processName,
    command,
    status,
    success,
    runtime,
    exitCode,
  } = details;
  if (
    !isProcessId(processId) ||
    !text(processName) ||
    !text(command) ||
    (status !== "exited" && status !== "killed") ||
    typeof success !== "boolean" ||
    !text(runtime) ||
    !isExitCode(exitCode)
  )
    return;
  return {
    processId,
    processName,
    command,
    status,
    success,
    runtime,
    exitCode,
  };
}

// A wait can consume the end notification. Only the extension's summary,
// never arbitrary log lines in the result body, can supply extra exit facts.
const COMPLETION =
  /^Process ".*" \((proc_\d+)\) (completed successfully|failed with exit code (\d+|\?)|was terminated) after (\d+h \d+m|\d+m \d+s|\d+s)\./;

function applyResult(proc: SessionProcess, result: ProcessToolView): void {
  const message = result.message ?? "";
  if (result.action === "output") {
    if (result.output) proc.recentOutput = result.output;
    const status = /\[(killed|exit\((\d+|\?)\))\]$/.exec(message);
    if (!status) return;
    if (proc.status === "unknown")
      proc.status = status[1] === "killed" ? "killed" : "exited";
    const code = parsedExitCode(status[2]);
    if (proc.status === "exited" && proc.exitCode === null && code !== null) {
      proc.exitCode = code;
      proc.success = code === 0;
    }
  } else if (result.action === "kill" && proc.status === "unknown") {
    proc.status = message.endsWith(" already exited") ? "exited" : "killed";
  } else if (result.action === "wait") {
    const reason = result.wait?.reason;
    if (reason !== "exited" && reason !== "matched") return;
    // A match alone says nothing about completion, but a match on retained
    // output of an already finished job also includes the completion report.
    const report = COMPLETION.exec(message);
    if (!report) {
      if (reason === "exited" && proc.status === "unknown")
        proc.status = "exited";
      return;
    }
    const [, id, ending, code, runtime] = report;
    if (id !== proc.id) return;
    proc.runtime = runtime;
    proc.status = ending === "was terminated" ? "killed" : "exited";
    proc.success = ending === "completed successfully";
    proc.exitCode = proc.success ? 0 : parsedExitCode(code);
  }
}

/** Fold one branch in result order. Pi restarts its proc_N counter with each manager. */
export function extractSessionProcesses(
  branch: readonly SessionEntry[],
): SessionProcess[] {
  const history: SessionProcess[] = [];
  const calls = new Map<string, ProcessToolView>();
  const byId = new Map<string, SessionProcess>();
  const byName = new Map<string, SessionProcess | undefined>();
  let lastNumber = 0;
  function add(proc: SessionProcess) {
    history.push(proc);
    byId.set(proc.id, proc);
    const key = proc.name.toLowerCase();
    byName.set(key, byName.has(key) ? undefined : proc);
  }
  for (const entry of branch) {
    if (entry.type === "custom_message") {
      const update = processUpdate(entry.customType, entry.details);
      if (!update) continue;
      const { processId: id, processName: name, command, ...end } = update;
      const proc = byId.get(id);
      if (!proc) add({ id, name, command, ...end });
      else if (proc.command === command && proc.name === name)
        Object.assign(proc, end);
      continue;
    }
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part?.type !== "toolCall" || typeof part.id !== "string") continue;
        const call = processCall(part.name, part.arguments);
        if (call) calls.set(part.id, call);
        else calls.delete(part.id);
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    const call = calls.get(message.toolCallId);
    calls.delete(message.toolCallId);
    if (!call || message.toolName !== "process" || message.isError) continue;
    const result = processResult(call, message.details);
    if (!result?.success) continue;
    if (result.process) {
      const proc = result.process;
      const n = Number(proc.id.slice("proc_".length));
      // Preserve previous runs for display, not as lookup candidates.
      if (n <= lastNumber || byId.has(proc.id)) {
        byId.clear();
        byName.clear();
      }
      lastNumber = n;
      add({
        ...proc,
        status: proc.status === "running" ? "unknown" : proc.status,
        ...(result.completionSummaryFile
          ? { completionSummaryFile: result.completionSummaryFile }
          : {}),
      });
    } else if (call.id) {
      const proc = byId.get(call.id) ?? byName.get(call.id.toLowerCase());
      if (proc) applyResult(proc, result);
    }
  }
  return history.reverse();
}
