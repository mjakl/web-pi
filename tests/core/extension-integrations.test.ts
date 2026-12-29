import {
  extensionHistory,
  processStart,
  PROCESS_COMMAND,
} from "@adapters/fake/extension-history";
import { createFakeWorld } from "@adapters/fake/index";
import { extractSessionProcesses } from "@core/processes";
import { projectTranscript } from "@core/transcript";
import { createWorkspace } from "@core/workspace";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

const TS = "2026-12-12T10:00:00.000Z";

function tool(
  id: string,
  args: JsonObject,
  details?: JsonValue,
  options: {
    name?: string;
    text?: string;
    error?: boolean;
  } = {},
): [SessionEntry, SessionEntry] {
  const [call, result] = extensionHistory(id, null, [
    {
      id,
      name: options.name ?? "process",
      arguments: args,
      text: options.text ?? "result",
      details,
      isError: options.error,
    },
  ]);
  if (!call || !result) throw new Error("Expected tool pair");
  return [call, result];
}

function start(
  n = 1,
  name = "build",
  command = "pnpm build",
  completionSummaryFile?: string,
) {
  const id = `start-${String(n)}`;
  return extensionHistory(id, null, [
    processStart(id, {
      id: `proc_${String(n)}`,
      name,
      command,
      completionSummaryFile,
      pid: 4242,
      startTime: 1000,
      log: "/tmp/process.log",
    }),
  ]);
}

function update() {
  return {
    type: "custom_message",
    id: "notice",
    parentId: "start-1-result",
    timestamp: TS,
    customType: "pi-processes:update",
    display: true,
    content: "Process completed",
    details: {
      processId: "proc_1",
      processName: "build",
      command: "pnpm build",
      status: "exited",
      exitCode: 0,
      success: true,
      runtime: "12s",
    },
  } satisfies SessionEntry;
}

function wait(reason: string, message: string) {
  return tool(
    "wait",
    {
      action: "wait",
      id: "BUILD",
      ...(reason === "matched" ? { until: "output", pattern: "ok" } : {}),
    },
    {
      action: "wait",
      success: true,
      message,
      wait: { reason, waitedSeconds: 3 },
    },
  );
}

function projected(entries: SessionEntry[], deferToolOutput = false) {
  const { items } = projectTranscript(entries, { deferToolOutput });
  const first = items[0];
  const block = first?.kind === "assistant" && first.blocks[0];
  if (!block || block.kind !== "tool") throw new Error("Expected tool call");
  return block.call;
}

describe("pi-processes history", () => {
  it("keeps full arguments and raw paths, and distinguishes actual output from the history preview", () => {
    const command = `build\n${"x".repeat(300)}`;
    const entries = start(1, "build", command, "reports/end.md");
    const output = tool(
      "out",
      { action: "output", id: "proc_1" },
      {
        action: "output",
        success: true,
        message: '"build" (proc_1) [running]',
        output: ["last"],
      },
      { text: '"build" (proc_1) [running]\nfirst\nlast' },
    );
    expect(projected(entries).process).toMatchObject({
      command,
      completionSummaryFile: "reports/end.md",
      process: { command, status: "running" },
    });
    expect(projected(output, true).process?.output).toBeUndefined();
    expect(projected(output).process?.output).toEqual(["last"]);
    expect(projected(output).result?.text).toContain("first\nlast");
    expect(extractSessionProcesses([...entries, ...output])).toMatchObject([
      {
        command,
        completionSummaryFile: "reports/end.md",
        status: "unknown",
        success: null,
        recentOutput: ["last"],
      },
    ]);
  });

  it.each([
    [
      "matched",
      '"build" (proc_1) matched "ok" after 3s: ok',
      "unknown",
      null,
      null,
    ],
    [
      "timeout",
      '"build" (proc_1) is still running within 3s [running].',
      "unknown",
      null,
      null,
    ],
    [
      "matched",
      'Process "build" (proc_1) completed successfully after 2s. "build" (proc_1) matched "ok" after 0s: ok',
      "exited",
      true,
      0,
    ],
    ["exited", "Unrecognized completion report", "exited", null, null],
    [
      "exited",
      'Process "build" (proc_1) completed successfully after 1m 2s.',
      "exited",
      true,
      0,
    ],
    [
      "exited",
      'Process "build" (proc_1) failed with exit code 7 after 3s.',
      "exited",
      false,
      7,
    ],
    [
      "exited",
      'Process "build" (proc_1) was terminated after 3s.',
      "killed",
      false,
      null,
    ],
  ] as const)("wait %s: %s", (reason, message, status, success, exitCode) => {
    const result = wait(reason, message);
    expect(projected(result).process).toMatchObject({
      success: true,
      wait: { reason, waitedSeconds: 3 },
    });
    expect(extractSessionProcesses([...start(), ...result])).toMatchObject([
      { status, success, exitCode },
    ]);
  });

  it("pairs out-of-order results by tool call ID and never guesses between names", () => {
    const [kill, killed] = tool(
      "kill",
      { action: "kill", id: "proc_2" },
      { action: "kill", success: true, message: 'Terminated "build" (proc_2)' },
    );
    const [out, output] = tool(
      "out",
      { action: "output", id: "proc_1" },
      {
        action: "output",
        success: true,
        message: '"build" (proc_1) [exit(2)]',
        output: ["old"],
      },
    );
    const records = [...start(), ...start(2), ...wait("exited", "ambiguous")];
    expect(extractSessionProcesses(records).map((p) => p.status)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(
      extractSessionProcesses([...records, kill, out, output, killed]),
    ).toMatchObject([
      { id: "proc_2", status: "killed", success: null },
      {
        id: "proc_1",
        status: "exited",
        exitCode: 2,
        success: false,
        recentOutput: ["old"],
      },
    ]);
  });

  it("ignores thrown and structured errors and preserves terminal evidence", () => {
    const kill = { action: "kill", id: "build" };
    const records = [
      ...start(),
      ...tool("k1", kill, undefined, {
        error: true,
        text: "Process not found",
      }),
      ...tool("k2", kill, {
        action: "kill",
        success: false,
        message: "Could not confirm termination",
      }),
      ...tool("bad", { action: "start" }, undefined, { error: true }),
    ];
    expect(extractSessionProcesses(records)).toMatchObject([
      { status: "unknown" },
    ]);
    const already = tool("k3", kill, {
      action: "kill",
      success: true,
      message: 'Process "build" (proc_1) already exited',
    });
    expect(extractSessionProcesses([...records, ...already])).toMatchObject([
      { status: "exited", success: null },
    ]);
    const confirmed = tool("k4", kill, {
      action: "kill",
      success: true,
      message: "ok",
    });
    expect(extractSessionProcesses([...records, ...confirmed])).toMatchObject([
      { status: "killed", success: null },
    ]);
    expect(
      extractSessionProcesses([...records, update(), ...confirmed]),
    ).toMatchObject([
      { status: "exited", runtime: "12s", success: true, exitCode: 0 },
    ]);
  });

  it("keeps distinct starts across a resumed manager without inheriting output, files or completion", () => {
    const history = extractSessionProcesses([
      ...start(1, "build", "pnpm build", "old.md"),
      ...tool(
        "output",
        { action: "output", id: "proc_1" },
        {
          action: "output",
          success: true,
          message: '"build" (proc_1) [running]',
          output: ["old"],
        },
      ),
      update(),
      ...start(2, "tests"),
      ...start(1, "build", "new"),
      update(), // Delayed notification for the first command.
      ...wait("exited", "done"),
    ]);
    expect(history).toMatchObject([
      {
        id: "proc_1",
        command: "new",
        status: "exited",
        success: null,
        exitCode: null,
      },
      { id: "proc_2", status: "unknown" },
      {
        id: "proc_1",
        runtime: "12s",
        completionSummaryFile: "old.md",
        recentOutput: ["old"],
      },
    ]);
    expect(history[0]?.runtime).toBeUndefined();
    expect(history[0]?.completionSummaryFile).toBeUndefined();
    expect(history[0]?.recentOutput).toBeUndefined();
  });
});

it("requires a process call and a matching structured result, not just a tool name", () => {
  const args = { action: "kill", id: "proc_1" };
  const killed = {
    action: "kill",
    success: true,
    message: 'Terminated "build" (proc_1)',
  };
  const [call, result] = tool("other", args, killed);
  if (result.type !== "message" || result.message.role !== "toolResult")
    throw new Error("Expected result");
  result.message.toolName = "other";
  for (const entries of [
    [call, result],
    tool("other", args, killed, { name: "other" }),
    tool("other", { action: "kill" }, killed),
    tool("other", args, { ...killed, action: "start" }),
    tool("other", args, { ...killed, message: "   " }),
    tool(
      "other",
      { action: "start", name: "test", command: "test" },
      { action: "start", success: true, message: "ok", process: {} },
    ),
    tool(
      "other",
      { action: "output", id: "proc_1" },
      { action: "output", success: true, message: "ok", output: [42] },
    ),
    tool(
      "other",
      { action: "wait", id: "proc_1" },
      { action: "wait", success: true, message: "ok" },
    ),
  ]) {
    const generic = projected(entries);
    expect(generic.process).toBeUndefined();
    expect(generic.result?.text).toBe("result");
    expect(extractSessionProcesses([...start(), ...entries])).toMatchObject([
      { status: "unknown" },
    ]);
  }
});

it("requires both the namespaced update type and valid completion fields", () => {
  const notice = update();
  expect(projectTranscript([notice]).items[0]).toMatchObject({
    processUpdate: { processId: "proc_1", runtime: "12s", success: true },
  });
  for (const invalid of [
    { ...notice, customType: "other" },
    {
      ...notice,
      details: { ...notice.details, exitCode: "0" },
    },
    {
      ...notice,
      details: { ...notice.details, status: "running" },
    },
  ]) {
    expect(projectTranscript([invalid]).items[0]).not.toHaveProperty(
      "processUpdate",
    );
    expect(extractSessionProcesses([invalid])).toEqual([]);
  }
});

it("projects only matching Exa v1 evidence with safe source links", () => {
  const args = { queries: ["pi"], objective: "Docs", focus: "Setup" };
  const search = (details?: JsonValue) =>
    tool("search", args, details, {
      name: "pi_exa_search",
      text: "Full evidence",
    });
  const source = {
    url: "https://www.example.org/pi",
    title: "Docs",
    status: "ok",
    snippet: "Guide",
  };
  const error = {
    index: 2,
    code: "rate_limited",
    status: 429,
    requestId: "req-2",
  };
  const entries = search({
    version: 1,
    kind: "search",
    truncated: true,
    overflowPath: "/tmp/evidence.md",
    sources: [
      source,
      { url: "javascript:alert(1)", status: "ok" },
      { url: "https://user:pass@example.org", status: "ok" },
    ],
    errors: [error, { code: "timeout", requestId: 42 }],
  });
  const call = projected(entries);
  expect(projected(entries, true).exa?.sources[0]?.snippet).toBeUndefined();
  expect(projected(entries, true).exa?.sources).toHaveLength(1);
  expect(call.arguments).toEqual(args);
  expect(call.result?.text).toBe("Full evidence");
  expect(call.exa).toEqual({
    tool: "search",
    queries: ["pi"],
    truncated: true,
    overflowPath: "/tmp/evidence.md",
    sources: [{ ...source, domain: "example.org" }],
    errors: [error, { code: "timeout" }],
  });
  expect(
    projected(search({ version: 2, kind: "search", sources: [source] })).exa,
  ).toBeUndefined();
  expect(
    projected(search({ version: 1, kind: "search", sources: [{}] })).exa,
  ).toBeUndefined();
  expect(projected(search()).exa).toBeUndefined();
  expect(
    projected(search({ version: 1, kind: "fetch", sources: [] })).exa,
  ).toBeUndefined();
});

it("renders alternate and current branches without registrations but limits /ps to active history", async () => {
  const world = createFakeWorld({
    commands: [],
    sessions: [
      {
        summary: {
          id: "s",
          cwd: "/repo",
          createdAt: TS,
          modifiedAt: TS,
          fileSize: 1024,
        },
        entries: [...start(), ...start(2, "tests", "just test", "result.md")],
        leafId: "start-2-result",
      },
    ],
  });
  const workspace = createWorkspace(world);
  const live = await world.runtime.open({ sessionId: "s" });
  const folder = vi.spyOn(world.resources, "commands");
  const commands = vi.spyOn(live, "commands");
  const card = { blocks: [{ call: { process: { action: "start" } } }] };
  expect((await workspace.viewSession("s"))?.items).toMatchObject([card]);
  expect(
    (await workspace.viewSession("s", { leaf: "start-1-result" }))?.items,
  ).toMatchObject([card]);
  expect(
    (await workspace.toolCall("s", "start-1-result", "start-1"))?.process?.name,
  ).toBe("build");
  expect(commands).not.toHaveBeenCalled();
  expect(await workspace.sessionProcesses("s")).toBeUndefined();
  commands.mockReturnValue([PROCESS_COMMAND]);
  expect(await workspace.sessionProcesses("s")).toMatchObject({
    cwd: "/repo",
    processes: [
      { id: "proc_2", status: "unknown", completionSummaryFile: "result.md" },
    ],
  });
  expect(folder).not.toHaveBeenCalled();
});
