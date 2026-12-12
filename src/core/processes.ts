import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export type ProcessPreviewView = {
  id: string;
  name: string;
  pid: number;
  command: string;
  startTime: number;
  endTime: number | null;
  status: "running" | "exited" | "killed";
  exitCode: number | null;
  success: boolean | null;
};

export type ProcessToolView = {
  action: string;
  name?: string;
  command?: string;
  id?: string;
  until?: string;
  pattern?: string;
  timeoutSeconds?: number;
  completionSummaryFile?: string;
  success?: boolean;
  message?: string;
  process?: ProcessPreviewView;
  output?: string[];
  wait?: {
    reason: string;
    waitedSeconds: number;
    line?: string;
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

/** A historical start is not a liveness probe, even in a resumed live session. */
export type SessionProcess = {
  id: string;
  name: string;
  pid?: number;
  command: string;
  status: ProcessPreviewView["status"] | "unknown";
  exitCode: number | null;
  success: boolean | null;
  startTime?: number;
  endTime?: number | null;
  runtime?: string;
  recentOutput?: string[];
  completionSummaryFile?: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function processCall(
  name: string,
  args: unknown,
): ProcessToolView | undefined {
  if (name !== "process" || !record(args)) return;
  const { action, timeoutSeconds } = args;
  if (
    action !== "start" &&
    action !== "wait" &&
    action !== "output" &&
    action !== "kill"
  )
    return;
  const call: ProcessToolView = { action };
  for (const key of [
    "name",
    "command",
    "id",
    "until",
    "pattern",
    "completionSummaryFile",
  ] as const) {
    if (typeof args[key] === "string") call[key] = args[key];
  }
  if (typeof timeoutSeconds === "number" && Number.isFinite(timeoutSeconds))
    call.timeoutSeconds = timeoutSeconds;
  return call;
}

function preview(value: unknown): ProcessPreviewView | undefined {
  if (!record(value)) return;
  const { id, name, pid, command, startTime, status, success } = value;
  if (
    typeof id !== "string" ||
    !id ||
    typeof name !== "string" ||
    !name ||
    typeof pid !== "number" ||
    !Number.isFinite(pid) ||
    typeof command !== "string" ||
    typeof startTime !== "number" ||
    !Number.isFinite(startTime) ||
    (status !== "running" && status !== "exited" && status !== "killed")
  )
    return;
  return {
    id,
    name,
    pid,
    command,
    startTime,
    status,
    endTime: numberOrNull(value["endTime"]),
    exitCode: numberOrNull(value["exitCode"]),
    success: typeof success === "boolean" ? success : null,
  };
}

/** Tool success is not process success. Only start returns a process preview. */
export function processResult(
  call: ProcessToolView,
  details: unknown,
): ProcessToolView {
  if (!record(details) || details["action"] !== call.action) return call;
  const { success, message, output, wait } = details;
  const result = { ...call };
  if (typeof success === "boolean") result.success = success;
  if (typeof message === "string") result.message = message;
  if (call.action === "start" && success === true) {
    const proc = preview(details["process"]);
    // The extension truncates and sanitizes its preview, not the arguments.
    if (proc)
      result.process = {
        ...proc,
        command: call.command ?? proc.command,
        name: call.name?.trim() ?? proc.name,
      };
  }
  if (call.action === "output" && Array.isArray(output))
    result.output = output.filter(
      (line): line is string => typeof line === "string",
    );
  if (call.action === "wait" && record(wait)) {
    const { reason, waitedSeconds, line } = wait;
    if (
      typeof reason === "string" &&
      typeof waitedSeconds === "number" &&
      Number.isFinite(waitedSeconds)
    ) {
      result.wait = {
        reason,
        waitedSeconds,
        ...(typeof line === "string" ? { line } : {}),
      };
    }
  }
  return result;
}

export function processUpdate(
  customType: string,
  details: unknown,
): ProcessUpdateView | undefined {
  if (customType !== "pi-processes:update" || !record(details)) return;
  const { processId, processName, command, status, success, runtime } = details;
  if (
    typeof processId !== "string" ||
    !processId ||
    typeof processName !== "string" ||
    !processName ||
    typeof command !== "string" ||
    (status !== "exited" && status !== "killed") ||
    typeof success !== "boolean" ||
    typeof runtime !== "string"
  )
    return;
  return {
    processId,
    processName,
    command,
    status,
    success,
    runtime,
    exitCode: numberOrNull(details["exitCode"]),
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
    const code = numberOrNull(Number(status[2]));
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
    proc.exitCode = proc.success ? 0 : numberOrNull(Number(code));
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
      }
      continue;
    }
    if (message.role !== "toolResult" || message.toolName !== "process")
      continue;
    const call = calls.get(message.toolCallId);
    calls.delete(message.toolCallId);
    if (!call || message.isError) continue;
    const result = processResult(call, message.details);
    if (!result.success) continue;
    if (result.process) {
      const proc = result.process;
      const n = Number(/^proc_(\d+)$/.exec(proc.id)?.[1]);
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
