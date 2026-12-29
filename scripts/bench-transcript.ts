// Run with node --import tsx scripts/bench-transcript.ts. Real JSONL reader and
// Hono routes, fake runtime and models. No network, user sessions or extensions.
import { assistantEntry, createFakeWorld, userEntry } from "@adapters/fake";
import { createPiSessionCatalog } from "@adapters/pi/session-catalog";
import { toolProgress } from "@core/transcript";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialize } from "node:v8";
import assert from "node:assert/strict";

async function measure(label: string, run: () => unknown, batch = 1) {
  const times: number[] = [];
  for (let sample = -4; sample < 21; sample++) {
    const start = performance.now();
    for (let i = 0; i < batch; i++) await run();
    if (sample >= 0) times.push((performance.now() - start) / batch);
  }
  times.sort((a, b) => a - b);
  process.stdout.write(
    `${label}: ${String(times[10]?.toFixed(4))} ms median\n`,
  );
}

const cwd = await mkdtemp(join(tmpdir(), "web-pi-bench-"));
const sessions = createPiSessionCatalog({ agentDir: cwd });
try {
  const id = "bench";
  const timestamp = new Date().toISOString();
  const entries: SessionEntry[] = [];
  const output = "src/example.ts: tests passed\n".repeat(600);
  for (let n = 0; n < 600; n++) {
    const i = String(n);
    const call = assistantEntry(`c${i}`, `u${i}`, "", 1000);
    assert(call.type === "message" && call.message.role === "assistant");
    call.message.stopReason = "toolUse";
    call.message.content = [
      {
        type: "toolCall",
        id: `t${i}`,
        name: "bash",
        arguments: { command: `pnpm test src/example${i}.ts` },
      },
    ];
    entries.push(
      userEntry(
        `u${i}`,
        entries.at(-1)?.id ?? null,
        `Check the tests for example ${i}`,
      ),
      call,
      {
        type: "message",
        id: `r${i}`,
        parentId: call.id,
        timestamp,
        message: {
          role: "toolResult",
          toolCallId: `t${i}`,
          toolName: "bash",
          content: [{ type: "text", text: output }],
          isError: false,
          timestamp: Date.now(),
        },
      },
      assistantEntry(
        `a${i}`,
        `r${i}`,
        `Tests **passed** for example ${i}.`,
        2000,
      ),
    );
  }
  const file = join(cwd, "bench.jsonl");
  const jsonl = `${[
    { type: "session", version: 3, id, cwd, timestamp },
    ...entries,
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n")}\n`;
  await writeFile(file, jsonl);
  sessions.remember(id, file);
  const fileSize = Buffer.byteLength(jsonl);
  process.stdout.write(
    `${process.version}, ${String(entries.length)} entries, ${String(fileSize)} bytes\n`,
  );
  const world = createFakeWorld({
    sessions: [
      {
        summary: {
          id,
          cwd,
          fileSize,
          createdAt: timestamp,
          modifiedAt: timestamp,
        },
        entries,
      },
    ],
  });
  const deps = { ...world, sessions };
  const workspace = createWorkspace(deps);
  const app = createWebApp({ workspace, defaultCwd: cwd, staticRoot: cwd });
  async function get(path: string, expected: string) {
    const response = await app.request(`/sessions/bench${path}`, {
      headers: { "HX-Target": "div#session-region" },
    });
    assert.equal(response.status, 200);
    assert((await response.text()).includes(expected));
  }
  await measure("First view (fresh workspace, warm filesystem)", async () => {
    assert(
      (
        await createWorkspace({ ...createFakeWorld(), sessions }).viewSession(
          id,
        )
      )?.items.length,
    );
  });
  await measure("Reopen session fragment", () => get("", "entry-a599"));
  await measure("Earlier page", () =>
    get("/earlier?before=u580&leaf=a599", "entry-a579"),
  );
  await measure("Open tool output", () =>
    get("/entries/r588/tool-result/t588", "tests passed"),
  );
  await measure("Lookup deferred call", async () => {
    assert.equal(
      (await workspace.toolCall(id, "r588", "t588"))?.result?.text,
      output,
    );
  });
  // Measure the value format used on the private backend socket, not HTML.
  for (const deferToolOutput of [false, true]) {
    const view = await workspace.viewSession(id, {
      through: "u500",
      deferToolOutput,
    });
    assert(view?.items.length === 300);
    process.stdout.write(
      `100-turn RPC view (deferToolOutput=${String(deferToolOutput)}): ${String(serialize(view).length)} bytes\n`,
    );
  }
  await world.runtime.open({ sessionId: id });
  await measure("Live view at settled cursor", async () => {
    assert.equal(
      (await workspace.viewSession(id, { after: "a599" }))?.items.length,
      0,
    );
  });
  const progress = { content: [{ type: "text", text: output.repeat(3) }] };
  await measure(
    "Tool progress (52 KB)",
    () => {
      assert.equal(toolProgress(progress), "src/example.ts: tests passed");
    },
    100,
  );
} finally {
  await sessions.dispose();
  await rm(cwd, { recursive: true, force: true });
}
