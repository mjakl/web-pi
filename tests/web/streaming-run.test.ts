// A long agent run: each connection sends a finished message once and then
// morphs only what is still in flight, finished reasoning follows the same
// budget as a settled page, and reasoning the reader already has stays put.

import { assistantEntry } from "@adapters/fake/index";
import type { HTMLDetailsElement, HTMLTemplateElement } from "happy-dom";
import { expect, it } from "vitest";
import { parseHtml, reconnected, required } from "#/web/helpers";
import { disconnectable } from "#/web/fixtures/disconnect";
import {
  open,
  openDetails,
  rawFrames,
  renderStart,
  streamingFixture,
} from "#/web/fixtures/streaming";

function thinkingRequests(requests: Request[]) {
  return requests.filter((request) =>
    new URL(request.url).pathname.includes("/thinking/"),
  );
}

/** `count` rounds of the fixture's agent loop, each reasoning `chars`. */
function rounds(count: number, chars = 100): number[] {
  return Array.from({ length: count }, () => chars);
}

/** Ids of the rounds the page shows in its running turn, in page order. */
function roundsInTurn(document: {
  querySelectorAll(selector: string): Iterable<{ id: string }>;
}) {
  return [...document.querySelectorAll('#turn [id^="entry-round-"]')].map(
    (element) => element.id,
  );
}

function roundIds(count: number): string[] {
  return Array.from(
    { length: count },
    (_, round) => `entry-round-${String(round).padStart(4, "0")}`,
  );
}

async function nextRender(next: () => Promise<string>) {
  for (;;) {
    const frame = await next();
    if (renderStart(frame)) return frame;
  }
}

it("omits only identical status and recovery on ordinary live-tail updates", async () => {
  const f = await streamingFixture();
  f.agentRun([]);
  const next = await rawFrames(f);
  const first = await next();
  expect(first).toContain('id="model-selector"');
  f.agentRun([], 100);
  f.emit("activity");
  const tail = await nextRender(next);
  expect(tail).toContain('hx-target="#turn-live"');
  expect(tail).toContain("p".repeat(100));
  expect(tail).not.toContain('hx-target="#status"');
  expect(tail).not.toContain("data-live-recovery");
  expect(tail).not.toContain('id="model-selector"');

  // A changed pick alone still needs the status swap to mirror the lock.
  const model = { ...required(f.snapshot.status.model), name: "Another model" };
  f.update({ status: { ...f.snapshot.status, model } }, "activity");
  const pick = await nextRender(next);
  expect(pick).toContain('hx-target="#status"');
  expect(pick).toContain("Another model");
  expect(pick).not.toContain("data-live-recovery");

  // A receipt can change even when no visible text does.
  const viewSession = f.workspace.viewSession;
  f.workspace.viewSession = async (...args) => ({
    ...required(await viewSession(...args)),
    activityVersion: "new-receipt",
  });
  f.emit("activity");
  const receipt = parseHtml(await nextRender(next));
  expect(
    receipt
      .querySelector("#session-activity")
      ?.getAttribute("data-activity-version"),
  ).toBe("new-receipt");
  expect(
    receipt.querySelector('hx-partial[hx-target="#status"]'),
  ).not.toBeNull();

  // A delayed settlement can see exactly the same still-running snapshot.
  f.emit("turn_done");
  f.emit("completed");
  const settlement = parseHtml(await nextRender(next));
  expect(
    settlement.querySelector('hx-partial[hx-target="#status"]'),
  ).not.toBeNull();
  expect(
    settlement.querySelector("template[data-live-recovery]"),
  ).not.toBeNull();
  expect(await next()).toContain("event: settled");
  expect(await next()).toContain("event: done");
});

it("keeps unchanged controls in place through a morph and applies later status changes", async () => {
  const f = await streamingFixture();
  f.agentRun([]);
  const { document, firstFrame } = await open(f);
  await firstFrame;
  const state = required(document.querySelector("#session-state"));
  const recovery = required(
    document.querySelector("template[data-live-recovery]"),
  );
  const selector = required(document.querySelector("#model-selector"));
  f.update(
    {
      partial: {
        ...required(f.snapshot.partial),
        content: [{ type: "text", text: "more text" }],
      },
    },
    "activity",
  );
  await expect
    .poll(() => document.querySelector("#turn-live")?.textContent)
    .toContain("more text");
  expect(document.querySelector("#session-state")).toBe(state);
  expect(document.querySelector("template[data-live-recovery]")).toBe(recovery);
  expect(
    document.querySelector("#model-trigger")?.hasAttribute("disabled"),
  ).toBe(true);

  f.update(
    {
      status: {
        ...f.snapshot.status,
        title: "Working",
        queue: [{ text: "a < b", behavior: "steer" }],
      },
    },
    "activity",
  );
  await expect.poll(() => document.title).toBe("Working");
  expect(
    document.querySelector("#status .composer-queue")?.textContent,
  ).toContain("a < b");
  expect(document.querySelector("#model-selector")).toBe(selector);
  expect(document.querySelector("template[data-live-recovery]")).toBe(recovery);

  f.agentRun([100]);
  f.emit("activity");
  await expect
    .poll(() => document.querySelector("#stats-trigger")?.getAttribute("title"))
    .toContain("in: 90");
  const fresh = required(
    document.querySelector<HTMLTemplateElement>("template[data-live-recovery]"),
  );
  expect(fresh.getAttribute("data-content-leaf")).toBe("result-0000");
  expect(fresh.innerHTML).toContain("in: 90");
});

it("keeps a live update the same size however many messages the run finished", async () => {
  const f = await streamingFixture();
  f.agentRun([]);
  const next = await rawFrames(f);
  await nextRender(next);
  const updates: string[] = [];
  for (let count = 1; count <= 30; count += 1) {
    f.agentRun(rounds(count, 2_000));
    f.emit("activity");
    updates.push(await nextRender(next));
  }
  // Cumulative counts can gain digits in both the live and stop-recovery
  // headers. Everything else must stay constant rather than resend history.
  const sizes = updates.map((frame) => {
    const document = parseHtml(frame);
    const recovery = required(
      document.querySelector<HTMLTemplateElement>(
        "template[data-live-recovery]",
      ),
    );
    for (const root of [document, recovery.content]) {
      required(
        root.querySelector('hx-partial[hx-target="#stats-trigger"]'),
      ).remove();
    }
    return new TextEncoder().encode(document.body.innerHTML).length;
  });
  expect(new Set(sizes).size).toBe(1);
  // Each update carries only the round that finished since the one before.
  updates.forEach((frame, round) => {
    expect(new Set(frame.match(/Step \d{4}/g))).toEqual(
      new Set([`Step ${String(round).padStart(4, "0")}`]),
    );
  });
});

it("starts every connection with the whole run, a reconnection too", async () => {
  const f = await streamingFixture();
  f.agentRun(rounds(3));
  const first = await (await rawFrames(f))();
  const reconnection = await (
    await rawFrames(f, "", { headers: { "Last-Event-ID": "settled=" } })
  )();
  for (const frame of [first, reconnection]) {
    expect(frame).toContain("data-live-recovery");
    expect(frame).toContain('id="model-selector"');
    expect(frame).toContain(
      '<hx-partial hx-target="#turn" hx-swap="innerMorph">',
    );
    expect(new Set(frame.match(/Step \d{4}/g))).toEqual(
      new Set(["Step 0000", "Step 0001", "Step 0002"]),
    );
  }
});

it("starts a reconnection with the whole run, without duplicates or gaps", async () => {
  const f = await streamingFixture();
  f.agentRun(rounds(2));
  const transport = disconnectable((request) => f.app.request(request));
  const { document, firstFrame } = await open(f, undefined, transport.request);
  await firstFrame;
  f.agentRun(rounds(3));
  f.emit("activity");
  await expect.poll(() => roundsInTurn(document)).toEqual(roundIds(3));
  const reconnect = reconnected(required(document.querySelector("main")));
  required(transport.connections[0]).disconnect();
  f.agentRun(rounds(5));
  await reconnect;
  expect(transport.connections).toHaveLength(2);
  expect(roundsInTurn(document)).toEqual(roundIds(5));
  f.agentRun(rounds(6));
  f.emit("activity");
  await expect.poll(() => roundsInTurn(document)).toEqual(roundIds(6));
  expect(
    document.querySelectorAll('#turn [id^="entry-partial-"]'),
  ).toHaveLength(1);
  expect(document.querySelectorAll("#entry-run-user")).toHaveLength(1);
});

it("sends a message that failed with its tool call unanswered once", async () => {
  const f = await streamingFixture();
  f.agentRun(rounds(1));
  // Pi runs no tool call of a failed message; the retry streams on behind it.
  const failed = assistantEntry("failed", "result-0000", "", 100);
  if (failed.type !== "message" || failed.message.role !== "assistant")
    throw new Error("Invalid failed fixture");
  failed.message.stopReason = "error";
  failed.message.errorMessage = "overloaded";
  failed.message.content = [
    { type: "text", text: "Half an answer" },
    {
      type: "toolCall",
      id: "call-lost",
      name: "read",
      arguments: { path: "src/lost.ts" },
    },
  ];
  const branch = [...f.snapshot.branch, failed];
  f.update({ branch, entries: branch });
  const next = await rawFrames(f);
  expect(await nextRender(next)).toContain("Half an answer");
  f.emit("activity");
  const update = await nextRender(next);
  expect(update).toContain('hx-target="#turn-live"');
  expect(update).not.toContain("Half an answer");
});

it("hands a run that streamed in parts over to settled history in one copy", async () => {
  const f = await streamingFixture();
  f.agentRun(rounds(1));
  const { document, firstFrame } = await open(f);
  await firstFrame;
  f.agentRun(rounds(2));
  f.emit("activity");
  await expect.poll(() => roundsInTurn(document)).toEqual(roundIds(2));
  const answer = assistantEntry("final-answer", "result-0001", "All done", 100);
  const branch = [...f.snapshot.branch, answer];
  f.update(
    {
      branch,
      entries: branch,
      turnStart: branch.length,
      partial: undefined,
      status: { ...f.snapshot.status, running: false, tools: [] },
    },
    "turn_done",
  );
  await expect
    .poll(() => document.querySelector("#messages")?.textContent)
    .toContain("All done");
  expect(document.querySelector("#turn")?.textContent).toBe("");
  for (const id of ["entry-run-user", ...roundIds(2), "entry-final-answer"]) {
    expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
    expect(document.querySelector(`#messages [id="${id}"]`)).not.toBeNull();
  }
});

it("keeps finished reasoning beyond the budget out of live frames, never the partial's", async () => {
  const f = await streamingFixture();
  f.agentRun([25_000, 25_000, 25_000], 25_000);
  const next = await rawFrames(f);
  const frame = await next();
  expect(renderStart(frame)).toBe(true);
  expect(frame).toContain("partial reasoning ");
  expect(frame).toContain("reasoning 0002 ");
  for (const round of ["0000", "0001"]) {
    expect(frame).not.toContain(`reasoning ${round} `);
    expect(frame).toContain(`/entries/round-${round}/thinking/0`);
  }
});

it("keeps reasoning on the page when a later frame defers it", async () => {
  const f = await streamingFixture();
  f.agentRun([100]);
  const { document, requests, firstFrame } = await open(f);
  await firstFrame;
  const card = required(
    document.querySelector<HTMLDetailsElement>("#thinking-round-0000-0"),
  );
  openDetails(card);
  expect(card.textContent).toContain("reasoning 0000 ");
  f.agentRun([100, 25_000]);
  f.emit("activity");
  await expect
    .poll(() => document.querySelector("#turn")?.textContent)
    .toContain("reasoning 0001 ");
  expect(document.querySelector("#thinking-round-0000-0")).toBe(card);
  expect(card.open).toBe(true);
  expect(card.textContent).toContain("reasoning 0000 ");
  expect(thinkingRequests(requests)).toEqual([]);
});

it("fetches deferred reasoning in the running turn on open and keeps it", async () => {
  const f = await streamingFixture();
  f.agentRun([100, 25_000, 100]);
  const { document, requests, firstFrame } = await open(f);
  await firstFrame;
  const card = required(
    document.querySelector<HTMLDetailsElement>("#thinking-round-0000-0"),
  );
  expect(card.textContent).toContain("Loading thinking...");
  openDetails(card);
  await expect.poll(() => card.textContent).toContain("reasoning 0000 ");
  f.update(
    {
      partial: {
        ...required(f.snapshot.partial),
        content: [{ type: "text", text: "next words" }],
      },
    },
    "activity",
  );
  await expect
    .poll(() => document.querySelector("#turn")?.textContent)
    .toContain("next words");
  expect(document.querySelector("#thinking-round-0000-0")).toBe(card);
  expect(card.textContent).toContain("reasoning 0000 ");
  expect(thinkingRequests(requests)).toHaveLength(1);
});

it("keeps one status in place across blank thinking, folded tools and progress", async () => {
  const f = await streamingFixture();
  f.agentRun([100]);
  const blank = { type: "thinking", thinking: "" } as const;
  const partial = { ...required(f.snapshot.partial), content: [blank] };
  f.update({ partial });
  const { document, firstFrame } = await open(f);
  await firstFrame;
  const line = required(document.querySelector('#turn-live > [role="status"]'));
  const check = (label: string) => {
    expect(document.querySelectorAll("#turn .chat-activity")).toHaveLength(1);
    expect(document.querySelector("#turn-live > .chat-activity")).toBe(line);
    expect(line.textContent).toBe(label);
    expect(
      document.querySelector("#turn-live > .assistant-message"),
    ).toBeNull();
  };
  check("Working");
  const tool = { id: "next", name: "read" };
  f.update(
    {
      partial: {
        ...partial,
        content: [
          blank,
          { type: "toolCall", ...tool, arguments: { path: "test.ts" } },
        ],
      },
      status: { ...f.snapshot.status, tools: [tool] },
    },
    "activity",
  );
  await expect
    .poll(() => document.querySelector("#turn-live .tool-card"))
    .not.toBeNull();
  check("Working");
  expect(
    document.querySelector("#turn-live .process-details.is-continuation"),
  ).not.toBeNull();
  f.update(
    {
      status: {
        ...f.snapshot.status,
        tools: [{ ...tool, progress: "scanning" }],
      },
    },
    "activity",
  );
  await expect.poll(() => line.textContent).toBe("Running read... scanning");
  check("Running read... scanning");
  f.agentRun([100, 100]);
  f.update({ partial: undefined }, "activity");
  await expect.poll(() => roundsInTurn(document)).toEqual(roundIds(2));
  check("Working");
  f.finish("All done");
  await expect
    .poll(() => document.querySelector("#messages")?.textContent)
    .toContain("All done");
  expect(document.querySelector(".chat-activity")).toBeNull();
});

it("carries an opened partial thinking row into completed work, not past the next prose", async () => {
  const f = await streamingFixture();
  f.agentRun([]);
  const { document, firstFrame } = await open(f);
  await firstFrame;
  const initial = required(
    document.querySelector<HTMLDetailsElement>("#turn .process-details"),
  );
  openDetails(initial);
  openDetails(
    required(initial.querySelector<HTMLDetailsElement>(".thinking-card")),
  );
  f.agentRun(rounds(1));
  f.emit("activity");
  await expect.poll(() => roundsInTurn(document)).toEqual(roundIds(1));
  expect(
    document
      .querySelector("#thinking-round-0000-0[open]")
      ?.closest(".process-details[open]"),
  ).not.toBeNull();
  expect(
    document.querySelector("#entry-round-0000")?.closest("details"),
  ).toBeNull();
  expect(
    document.querySelectorAll("#turn .process-details:not(.is-continuation)"),
  ).toHaveLength(2);
  expect(
    document
      .querySelector("#tool-round-0000--call-0000")
      ?.closest(".process-details")
      ?.hasAttribute("open"),
  ).toBe(false);
});
