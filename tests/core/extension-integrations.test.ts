import {
  assistantEntry,
  createFakeWorld,
  userEntry,
} from "@adapters/fake/index";
import { NO_INTEGRATIONS } from "@core/ports";
import { extractSessionProcesses } from "@core/session-entries";
import { projectTranscript } from "@core/transcript";
import { createWorkspace } from "@core/workspace";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

const TS = "2026-12-12T10:00:00.000Z";
const integrations = { processes: true, exa: true, subagent: true };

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
  const name = options.name ?? "process";
  const call = assistantEntry(id, null, "", 20);
  if (call.type !== "message" || call.message.role !== "assistant")
    throw new Error("Expected assistant");
  call.message.content = [{ type: "toolCall", id, name, arguments: args }];
  call.message.stopReason = "toolUse";
  return [
    call,
    {
      type: "message",
      id: `${id}-result`,
      parentId: id,
      timestamp: TS,
      message: {
        role: "toolResult",
        toolName: name,
        toolCallId: id,
        content: [{ type: "text", text: options.text ?? "result" }],
        details,
        isError: options.error ?? false,
        timestamp: Date.parse(TS),
      },
    },
  ];
}

function start(
  n = 1,
  name = "build",
  command = "pnpm build",
  completionSummaryFile?: string,
) {
  return tool(
    `start-${String(n)}`,
    {
      action: "start",
      name,
      command,
      ...(completionSummaryFile ? { completionSummaryFile } : {}),
    },
    {
      action: "start",
      success: true,
      message: `Started "${name}" (proc_${String(n)}, PID: 4242)`,
      process: {
        id: `proc_${String(n)}`,
        name,
        pid: 4242,
        command: command.slice(0, 192),
        startTime: 1000,
        endTime: null,
        status: "running",
        exitCode: null,
        success: null,
      },
    },
  );
}

function update(): SessionEntry {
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
  };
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

function projected(entries: SessionEntry[], enabled = true) {
  const { items } = projectTranscript(entries, enabled ? { integrations } : {});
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
    expect(
      extractSessionProcesses([...records, update(), ...already]),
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
        { action: "output", success: true, output: ["old"] },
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

it("gates process cards and completion notices", () => {
  const entries = [...start(), update()];
  expect(projected(entries, false).process).toBeUndefined();
  expect(projectTranscript(entries).items[1]).not.toHaveProperty(
    "processUpdate",
  );
  expect(projectTranscript(entries, { integrations }).items[1]).toMatchObject({
    processUpdate: { processId: "proc_1", runtime: "12s", success: true },
  });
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
  expect(projected(entries, false).exa).toBeUndefined();
  expect(projected(search()).exa).toBeUndefined();
  expect(
    projected(search({ version: 1, kind: "fetch", sources: [] })).exa,
  ).toBeUndefined();
});

function fixture(inspectionOnly = false) {
  const world = createFakeWorld({
    integrations,
    sessions: [
      {
        summary: {
          id: "s",
          cwd: "/repo",
          createdAt: TS,
          modifiedAt: TS,
          fileSize: 1024,
          inspectionOnly,
        },
        entries: [...start(), ...start(2, "tests", "just test", "result.md")],
        leafId: "start-2-result",
      },
    ],
  });
  return { world, workspace: createWorkspace(world) };
}

it("uses the live owner's capabilities on all branches, but only active-branch process history", async () => {
  const { world, workspace } = fixture();
  const live = await world.runtime.open({ sessionId: "s" });
  world.setIntegrations(NO_INTEGRATIONS);
  const lookup = vi.spyOn(world.resources, "integrations");
  const snapshot = live.snapshot();
  snapshot.status.statuses["processes"] = "\x1b[32m1 procs\x1b[0m";
  vi.spyOn(live, "snapshot").mockReturnValue(snapshot);
  const resolve = vi.spyOn(world.projects, "resolve");
  expect(await workspace.sessionProcesses("s")).toMatchObject({
    summary: { cwd: "/repo" },
    live: true,
    statusBadge: "1 procs",
    processes: [
      { id: "proc_2", status: "unknown", completionSummaryFile: "result.md" },
    ],
  });
  expect(resolve).not.toHaveBeenCalled();
  expect((await workspace.viewSession("s"))?.items).toMatchObject([
    { blocks: [{ call: { process: { action: "start" } } }] },
  ]);
  const alternate = await workspace.viewSession("s", {
    leaf: "start-1-result",
  });
  expect(alternate?.items).toMatchObject([
    { blocks: [{ call: { process: { action: "start" } } }] },
  ]);
  expect(
    (await workspace.toolCall("s", "start-1-result", "start-1"))?.process
      ?.action,
  ).toBe("start");
  expect(lookup).not.toHaveBeenCalled();
});

it.each([false, true])(
  "observation and deferred reads use only cached capabilities (inspection: %s)",
  async (inspection) => {
    const { world, workspace } = fixture(inspection);
    const lookup = vi.spyOn(world.resources, "integrations");
    const view = await workspace.viewSession("s");
    if (!view?.savedObservation) throw new Error("Expected saved session");
    const card = { blocks: [{ call: { process: { action: "start" } } }] };
    expect(view.items[0]).toMatchObject(card);
    world.store
      .get("s")
      ?.entries.push(userEntry("new", "start-2-result", "next"));
    const update = await workspace.observeSavedSession(
      "s",
      view.savedObservation,
    );
    expect(update).toMatchObject({
      kind: "changed",
      view: { items: [card, { kind: "user" }] },
    });
    expect(
      await workspace.toolCall("s", "start-2-result", "start-2"),
    ).toMatchObject({
      process: { action: "start" },
    });
    if (inspection)
      expect(await workspace.sessionProcesses("s")).toMatchObject({
        summary: { cwd: "/repo" },
        live: false,
        processes: [{ id: "proc_2", status: "unknown" }],
      });
    expect(lookup).not.toHaveBeenCalledWith("/repo", "prepare");
    world.setIntegrations(NO_INTEGRATIONS);
    expect(await workspace.sessionProcesses("s")).toBeUndefined();
    expect(lookup).toHaveBeenLastCalledWith(
      "/repo",
      inspection ? "current" : "prepare",
    );
  },
);
