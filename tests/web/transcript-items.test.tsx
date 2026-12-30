import { formatTimestamp } from "@web/views/transcript/shared";
import type { LiveStatus } from "@core/ports";
import type { AssistantItem, ToolCallView } from "@core/transcript";
import {
  Item,
  type ItemActions,
  Items,
  StarButton,
  ToolBody,
  TurnFragment,
} from "@web/views/Items";
import { WrittenFiles } from "@web/views/transcript/assistant";
import { describe, expect, it } from "vitest";
import { parseHtml, required } from "#/web/helpers";
import {
  answerItem,
  fixtureCalls,
  settledItems,
} from "./fixtures/transcript-items.ts";

it("formats each timestamp relative to the local day of this render", () => {
  const value = new Date(2025, 0, 3, 0, 5).toISOString();
  expect(formatTimestamp(value, new Date(2025, 0, 3))).toBe("00:05");
  expect(formatTimestamp(value, new Date(2025, 0, 4))).toBe("Jan 3 00:05");
  expect(formatTimestamp(value, new Date(2026, 0, 3))).toBe(
    "Jan 3, 2025 00:05",
  );
  expect(formatTimestamp("invalid")).toBe("");
});

const actions: ItemActions = {
  sessionId: "s1",
  cwd: "/repo/one",
  starred: new Set(["a2"]),
};

const status: LiveStatus = {
  running: true,
  compacting: false,
  bashRunning: false,
  model: null,
  thinkingLevel: "off",
  thinkingLevels: [],
  contextTokens: null,
  contextTokensEstimated: false,
  queue: [],
  compaction: null,
  compactionError: null,
  tools: [
    { id: "call-running", name: "grep", progress: "3 files" },
    { id: "call-sub4", name: "subagent", progress: "reading" },
  ],
  retry: null,
  hasSystemPrompt: false,
  hasActiveTools: false,
  statuses: {},
  widgets: [],
  dialog: null,
  custom: null,
  title: null,
  editorText: [],
  notices: [],
};

const runningSubagentCall: ToolCallView = {
  id: "active-subagent",
  name: "subagent",
  arguments: { calls: [{ agent: "researcher", prompt: "look around" }] },
  preview: "researcher",
  subagent: {
    calls: [{ agent: "researcher", prompt: "look around" }],
    runs: null,
    failed: false,
  },
};

const html = (node: unknown) => String(node);

const rendered = (node: unknown) => parseHtml(html(node));

describe("transcript items", () => {
  it.each([
    { label: "message", command: undefined },
    { label: "expanded skill", command: "/skill:deploy staging now" },
  ])("preserves $label source and attachment identities", ({ command }) => {
    const user = settledItems[0];
    if (user?.kind !== "user") throw new Error("Missing user fixture");
    const document = rendered(
      <Item
        item={{ ...user, ...(command ? { command } : {}) }}
        actions={actions}
      />,
    );
    const message = document.querySelector("#entry-u1");
    expect(message?.querySelector("[data-user-text]")?.textContent).toBe(
      command ?? user.text,
    );
    expect(message?.querySelector("[data-copy-source]")?.textContent).toBe(
      command ?? user.text,
    );
    const previews = [...document.querySelectorAll("[data-image-preview]")];
    expect(
      previews.map((button) => button.getAttribute("data-image-preview")),
    ).toEqual([
      "/sessions/s1/entries/u1/image/0",
      "/sessions/s1/entries/u1/image/1",
    ]);
    for (const button of previews) {
      expect(button.getAttribute("aria-haspopup")).toBe("dialog");
      expect(button.querySelector("img")?.getAttribute("src")).toBe(
        button.getAttribute("data-image-preview"),
      );
    }
    expect(message?.textContent).toContain("Fix the <b>bug</b>");
    expect(message?.querySelector("b, script")).toBeNull();
    if (command) {
      const disclosure = message?.querySelector("details");
      expect(disclosure?.open).toBe(false);
      expect(
        disclosure?.querySelector("summary [data-user-text]")?.textContent,
      ).toBe(command);
    }
  });

  it("shows provider errors and aborted empty answers without interpreting error text as HTML", () => {
    const document = rendered(
      <Items
        items={[
          {
            ...answerItem,
            entryId: "failed",
            blocks: [],
            stopReason: "error",
            errorMessage: '<img src=x onerror="alert(1)"> & denied',
          },
          {
            ...answerItem,
            entryId: "aborted",
            blocks: [],
            stopReason: "aborted",
          },
        ]}
        actions={actions}
      />,
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Error: <img src=x onerror="alert(1)"> & denied',
    );
    expect(document.querySelector("#entry-aborted")?.textContent).toContain(
      "Stopped",
    );
    expect(document.querySelector("img, script")).toBeNull();
  });

  it("keeps completed tools deferred and offers full output after the text budget", () => {
    const call = fixtureCalls.longTextCall;
    const document = rendered(
      <Item
        item={{ ...answerItem, blocks: [{ kind: "tool", call }] }}
        actions={actions}
      />,
    );
    const placeholder = document.querySelector("[hx-get]");
    expect(placeholder?.getAttribute("hx-get")).toBe(
      "/sessions/s1/entries/r7/tool-result/call-cat",
    );
    expect(placeholder?.getAttribute("hx-swap")).toBe("outerHTML");
    expect(placeholder?.getAttribute("hx-sync")).toBe("this:drop");
    expect(placeholder?.hasAttribute("hx-morph-skip")).toBe(true);
    expect(document.body.textContent).not.toContain("x".repeat(100));
    const cut = rendered(<ToolBody call={call} actions={actions} />);
    expect(cut.querySelector(".tool-output-text")?.textContent).toBe(
      "x".repeat(16 * 1024),
    );
    const more = cut.querySelector("button[hx-get]");
    expect(more?.getAttribute("hx-get")).toBe(
      "/sessions/s1/entries/r7/tool-result/call-cat?full=1",
    );
    expect(more?.getAttribute("hx-target")).toBe("closest .tool-result");
    expect(more?.getAttribute("hx-swap")).toBe("outerHTML");
    const full = rendered(<ToolBody call={call} actions={actions} full />);
    expect(full.querySelector(".tool-output-text")?.textContent).toBe(
      call.result?.text,
    );
    expect(full.querySelector("button[hx-get]")).toBeNull();
  });

  it("marks failed tools before and after body loading and escapes their input and output", () => {
    const input = '<img src=x onerror="alert(1)">';
    const call: ToolCallView = {
      ...fixtureCalls.longTextCall,
      arguments: { command: input },
      result: {
        entryId: "failed-tool",
        text: "denied <script>alert(1)</script> & retry",
        isError: true,
        images: [],
      },
    };
    const card = rendered(
      <Item
        item={{ ...answerItem, blocks: [{ kind: "tool", call }] }}
        actions={actions}
      />,
    );
    expect(
      card.querySelector(".tool-card")?.classList.contains("is-error"),
    ).toBe(true);
    expect(
      card
        .querySelector(".tool-deferred-output")
        ?.classList.contains("is-error"),
    ).toBe(true);
    const document = rendered(<ToolBody call={call} actions={actions} />);
    expect(
      document.querySelector(".tool-input")?.classList.contains("is-error"),
    ).toBe(true);
    expect(
      document.querySelector(".tool-output")?.classList.contains("is-error"),
    ).toBe(true);
    expect(document.querySelector(".tool-input")?.textContent).toBe(
      JSON.stringify({ command: input }, null, 2),
    );
    expect(document.querySelector(".tool-output-text")?.textContent).toBe(
      "denied <script>alert(1)</script> & retry",
    );
    expect(document.querySelector("script, img")).toBeNull();
  });

  it.each([undefined, "Subagents: 0/1 done, 1 running..."])(
    "lets the matching running subagent header own activity with progress=%s",
    (progress) => {
      const call = runningSubagentCall;
      const document = rendered(
        <TurnFragment
          items={[{ ...answerItem, blocks: [{ kind: "tool", call }] }]}
          actions={actions}
          status={{
            ...status,
            tools: [{ id: call.id, name: call.name, progress }],
          }}
        />,
      );
      const card = document.querySelector(".subagent-card");
      expect(card?.hasAttribute("open")).toBe(false);
      expect(card?.querySelector("summary")?.textContent).toContain(
        "Subagent · researcher",
      );
      expect(card?.querySelector(".subagent-status")?.textContent).toContain(
        "Running",
      );
      expect(document.querySelector(".chat-activity")).toBeNull();
      if (progress !== undefined) {
        expect(card?.querySelector("summary")?.textContent).toContain(progress);
        expect(document.body.textContent?.split(progress)).toHaveLength(2);
      }
      expect(card?.querySelector(".tool-result")?.textContent).toContain(
        "Prompt",
      );
      expect(card?.querySelector(".tool-result")?.textContent).toContain(
        "Run details",
      );
      expect(card?.querySelector(".tool-result")?.textContent).toContain(
        "Raw input",
      );
    },
  );

  it.each([
    "unmatched",
    "unrecognized",
    "other tool",
    "mixed tools",
    "bash activity",
    "completed card",
    "inspection-only",
    "settled turn",
  ])("preserves the activity footer for %s", (scenario) => {
    const call: ToolCallView = {
      ...runningSubagentCall,
      subagent:
        scenario === "unrecognized" ? undefined : runningSubagentCall.subagent,
      ...(scenario === "completed card"
        ? {
            result: {
              entryId: "result",
              text: "done",
              isError: false,
              images: [],
            },
          }
        : {}),
    };
    const tools = [
      {
        id: scenario === "unmatched" ? "another-call" : call.id,
        name: scenario === "other tool" ? "read" : "subagent",
        progress: "reading files",
      },
      ...(scenario === "mixed tools" ? [{ id: "read", name: "read" }] : []),
    ];
    const document = rendered(
      <TurnFragment
        items={[{ ...answerItem, blocks: [{ kind: "tool", call }] }]}
        actions={{ ...actions, inspectionOnly: scenario === "inspection-only" }}
        status={{
          ...status,
          running: scenario !== "settled turn",
          bashRunning: scenario === "bash activity",
          tools,
        }}
      />,
    );
    expect(document.querySelector(".chat-activity-label")?.textContent).toBe(
      scenario === "bash activity"
        ? "Running command..."
        : scenario === "mixed tools"
          ? "Running subagent, read..."
          : scenario === "other tool"
            ? "Running read... reading files"
            : "Running subagent... reading files",
    );
  });

  it("renders a non-interactive running compaction divider for manual and automatic compaction", () => {
    const manual = rendered(
      <TurnFragment
        items={[]}
        actions={actions}
        status={{ ...status, running: false, compacting: true, tools: [] }}
      />,
    );
    const manualStatus = manual.querySelector(
      "#compaction-status.compaction-marker.is-running",
    );
    expect(manualStatus?.tagName).toBe("DIV");
    expect(manualStatus?.getAttribute("role")).toBe("status");
    expect(manualStatus?.textContent).toBe("Compacting…");
    expect(manualStatus?.querySelectorAll(".compaction-rule")).toHaveLength(2);
    expect(manualStatus?.querySelector(".compaction-header")?.tagName).toBe(
      "DIV",
    );
    expect(manual.querySelector("details, summary")).toBeNull();
    expect(manual.querySelector(".chat-activity")).toBeNull();
    expect(manual.querySelectorAll('[role="status"]')).toHaveLength(1);

    const auto = rendered(
      <TurnFragment
        items={[
          {
            ...answerItem,
            blocks: [{ kind: "tool", call: runningSubagentCall }],
          },
        ]}
        actions={actions}
        status={{
          ...status,
          running: true,
          bashRunning: true,
          compacting: true,
          tools: [{ id: runningSubagentCall.id, name: "subagent" }],
        }}
      />,
    );
    const autoStatus = auto.querySelector(
      '#turn-live #compaction-status.compaction-marker.is-running[role="status"]',
    );
    expect(autoStatus?.textContent).toBe("Compacting…");
    expect(auto.querySelector(".chat-activity")).toBeNull();
    expect(auto.querySelectorAll('[role="status"]')).toHaveLength(1);

    const idle = rendered(
      <TurnFragment
        items={[]}
        actions={actions}
        status={{ ...status, running: false, compacting: false, tools: [] }}
      />,
    );
    expect(idle.querySelector(".compaction-marker")).toBeNull();
    expect(idle.querySelector(".chat-activity")).toBeNull();
  });

  it.each([
    ["anthropic/claude-opus-5-5", "claude-opus-5-5"],
    ["openrouter/anthropic/claude-x", "anthropic/claude-x"],
    ["bare-id", "bare-id"],
    ["provider/", "provider/"],
  ])("shows %s shortened only in the settled header", (model, short) => {
    const call: ToolCallView = {
      ...runningSubagentCall,
      result: { entryId: "done", text: "", isError: false, images: [] },
      subagent: {
        calls: [
          {
            agent: "ux",
            prompt: "review",
            model: "requested",
            thinking: "low",
          },
        ],
        runs: [
          {
            status: "completed",
            model,
            thinking: "medium",
            output: "done",
            captureTruncated: false,
            handledWithoutAgent: false,
          },
        ],
        failed: false,
      },
    };
    const card = rendered(
      <Item
        item={{ ...answerItem, blocks: [{ kind: "tool", call }] }}
        actions={actions}
      />,
    );
    const label = required(
      card.querySelector(".subagent-card > summary .subagent-model"),
    );
    expect(label.textContent).toBe(`${short} medium`);
    expect(label.getAttribute("title")).toBe(`${model} · medium`);
    const body = rendered(<ToolBody call={call} actions={actions} />);
    expect(body.querySelector(".subagent-meta")?.textContent).toBe("one");
    expect(body.querySelector(".subagent-settings")?.textContent).toContain(
      `Model${model}Reasoningmedium`,
    );
  });

  it.each([
    ["provider/x", "high", "x high"],
    ["provider/x", "low", "x"],
    ["other/x", "high", undefined],
    [undefined, "high", undefined],
  ])(
    "labels a group only with shared metadata (second agent: %s, %s)",
    (model, thinking, shared) => {
      const call: ToolCallView = {
        ...runningSubagentCall,
        subagent: {
          calls: [
            {
              agent: "ux",
              prompt: "one",
              model: "provider/x",
              thinking: "high",
            },
            { agent: "editor", prompt: "two", model, thinking },
          ],
          runs: null,
          failed: false,
        },
      };
      const card = rendered(
        <Item item={{ ...answerItem, blocks: [{ kind: "tool", call }] }} />,
      );
      expect(
        card.querySelector(".subagent-card > summary .subagent-model")
          ?.textContent,
      ).toBe(shared);
      const labels = [
        ...card.querySelectorAll(".subagent-agent > summary .subagent-model"),
      ];
      expect(labels.map((label) => label.getAttribute("title"))).toEqual([
        "provider/x · high",
        model ? `${model} · ${thinking}` : thinking,
      ]);
      expect(card.querySelector(".subagent-meta")).toBeNull();
    },
  );

  it("reports mixed subagent outcomes and preserves failure diagnostics and capture warnings in the deferred body", () => {
    const error = 'boom <img src=x onerror="alert(1)"> & retry';
    const call: ToolCallView = {
      id: "mixed-subagents",
      name: "subagent",
      arguments: { agents: ["a", "b", "c"] },
      preview: "3 agents",
      result: {
        entryId: "mixed-result",
        text: "mixed",
        isError: false,
        images: [],
      },
      subagent: {
        calls: [
          { agent: "a", prompt: "one" },
          { agent: "b", prompt: "two" },
          { agent: "c", prompt: "three" },
        ],
        runs: [
          {
            status: "completed",
            output: "Captured tail",
            captureTruncated: true,
            handledWithoutAgent: false,
          },
          {
            status: "failed",
            output: "",
            error,
            captureTruncated: false,
            handledWithoutAgent: false,
          },
          {
            status: "cancelled",
            output: "",
            captureTruncated: false,
            handledWithoutAgent: false,
          },
        ],
        failed: false,
      },
    };
    const card = rendered(
      <Item
        item={{ ...answerItem, blocks: [{ kind: "tool", call }] }}
        actions={actions}
      />,
    );
    expect(card.querySelector(".subagent-counts")?.textContent).toBe(
      "1 completed · 1 failed · 1 cancelled",
    );
    expect(card.body.textContent).not.toContain(error);
    const body = rendered(<ToolBody call={call} actions={actions} />);
    expect(
      body.querySelector(".subagent-status-failed")?.textContent,
    ).toContain("Failed");
    expect(
      body.querySelector(".subagent-status-cancelled")?.textContent,
    ).toContain("Cancelled");
    expect(body.querySelector(".subagent-error")?.textContent).toBe(error);
    expect(body.querySelector(".subagent-notice")?.textContent).toBe(
      "Only the end of the output was captured.",
    );
    expect(body.querySelector("script, img")).toBeNull();
  });

  it("marks a nonzero shell exit as failed and preserves its escaped diagnostic", () => {
    const shell = settledItems.find((item) => item.kind === "bash");
    if (!shell) throw new Error("Missing shell fixture");
    const output = "build failed <script>alert(1)</script> & stopped";
    const document = rendered(
      <Item
        item={{
          ...shell,
          command: "make",
          exitCode: 2,
          output,
          truncated: false,
          excluded: true,
        }}
        actions={actions}
      />,
    );
    expect(
      document.querySelector(".tool-card")?.classList.contains("is-error"),
    ).toBe(true);
    expect(
      document.querySelector(".tool-output")?.classList.contains("is-error"),
    ).toBe(true);
    expect(document.querySelector(".tool-output-text")?.textContent).toBe(
      output,
    );
    expect(document.querySelector("script")).toBeNull();
  });

  it("shows YAML front matter as the preview's card and any other --- block as Markdown", () => {
    const answer = (text: string) =>
      rendered(
        <Item
          item={{ ...answerItem, blocks: [{ kind: "text", text }] }}
          actions={actions}
        />,
      );
    const card = answer(
      "---\ntitle: Release notes\ntags: [web, pi]\nversion: 2\n---\n\nThe body",
    );
    const body = card.querySelector(".markdown-body");
    expect(
      body?.querySelector(".markdown-frontmatter-title")?.textContent,
    ).toBe("Release notes");
    expect(
      [...card.querySelectorAll(".markdown-frontmatter-tag")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["web", "pi"]);
    expect(
      card.querySelector(".markdown-frontmatter-row dt")?.textContent,
    ).toBe("version");
    expect(body?.querySelector("p")?.textContent).toBe("The body");
    const prose = answer("---\nPlan: do X\nand then Y\n---\n\nThe body");
    expect(prose.querySelector(".markdown-frontmatter")).toBeNull();
    for (const text of ["Plan: do X", "and then Y", "The body"])
      expect(prose.querySelector(".markdown-body")?.textContent).toContain(
        text,
      );
  });

  it("names a written file by its base name, whatever the separator", () => {
    const document = rendered(
      <WrittenFiles files={["/repo/src/answer.ts", "C:\\repo\\notes.md"]} />,
    );
    expect(
      [...document.querySelectorAll(".written-file")].map((chip) => [
        chip.getAttribute("aria-label"),
        chip.getAttribute("data-file-path"),
      ]),
    ).toEqual([
      ["Open answer.ts", "/repo/src/answer.ts"],
      ["Open notes.md", "C:\\repo\\notes.md"],
    ]);
  });

  it("keeps stars targeted at the answer and replaces only that button", () => {
    const document = rendered(
      <StarButton sessionId="s1" entryId="a2" starred />,
    );
    const button = document.querySelector("button");
    expect(button?.getAttribute("hx-post")).toBe("/sessions/s1/star");
    expect(JSON.parse(button?.getAttribute("hx-vals") ?? "{}")).toEqual({
      entryId: "a2",
      starred: false,
    });
    expect(button?.getAttribute("hx-target")).toBe("this");
    expect(button?.getAttribute("hx-swap")).toBe("outerHTML");
    expect(button?.getAttribute("aria-label")).toBe("Unstar answer");
  });

  it.each(["thinking", "tool", "text before thinking"])(
    "keeps a bookmarked reply's star off its %s process half",
    (process) => {
      const blocks: AssistantItem["blocks"] =
        process === "tool"
          ? [{ kind: "tool", call: fixtureCalls.editCall }]
          : [
              ...(process === "text before thinking"
                ? [{ kind: "text" as const, text: "An earlier thought" }]
                : []),
              {
                kind: "thinking",
                text: "Reasoning",
                index: 0,
                deferred: false,
              },
            ];
      const items = [
        required(settledItems[0]),
        { ...answerItem, blocks: [...blocks, ...answerItem.blocks] },
      ];
      for (const node of [
        <Items items={items} actions={actions} />,
        <TurnFragment items={items} actions={actions} status={null} />,
      ]) {
        const document = rendered(node);
        const processRow = document.querySelector("#fragment-a2-part-0");
        expect(processRow).not.toBeNull();
        expect(processRow?.querySelector(".answer-star-toggle")).toBeNull();
        expect(
          document
            .querySelector("#entry-a2 .answer-star-toggle")
            ?.getAttribute("aria-pressed"),
        ).toBe("true");
        expect(document.querySelectorAll(".answer-star-toggle")).toHaveLength(
          1,
        );
      }
    },
  );

  it.each(["intermediate", "mid-turn", "no separate reply"])(
    "keeps an existing %s bookmark available to unstar",
    (layout) => {
      const bookmarked: AssistantItem = {
        ...answerItem,
        blocks: [
          ...answerItem.blocks,
          { kind: "thinking", text: "Reasoning", index: 0, deferred: false },
        ],
      };
      const later = { ...answerItem, entryId: "a3" };
      const items =
        layout === "mid-turn"
          ? [bookmarked, later]
          : [
              required(settledItems[0]),
              bookmarked,
              ...(layout === "intermediate" ? [later] : []),
            ];
      const document = rendered(<Items items={items} actions={actions} />);
      const buttons = [
        ...document.querySelectorAll(
          '.answer-star-toggle[aria-pressed="true"]',
        ),
      ];
      expect(buttons).toHaveLength(1);
      expect(JSON.parse(buttons[0]?.getAttribute("hx-vals") ?? "{}")).toEqual({
        entryId: "a2",
        starred: false,
      });
    },
  );

  it("keeps turn and disclosure keys stable when a saved turn gains an answer", () => {
    const boundary = settledItems[0];
    if (!boundary) throw new Error("Missing fixture boundary");
    const thinking: AssistantItem = {
      ...answerItem,
      entryId: "reasoning",
      blocks: [{ kind: "thinking", text: "", index: 2, deferred: true }],
    };
    const before = html(
      <Items items={[boundary, thinking]} actions={actions} />,
    );
    const after = html(
      <Items
        items={[
          boundary,
          {
            ...thinking,
            blocks: [...thinking.blocks, { kind: "text", text: "Done" }],
          },
        ]}
        actions={actions}
      />,
    );
    for (const rendered of [before, after]) {
      expect(rendered).toContain('<section id="turn-u1"');
      expect(rendered).toContain('id="process-thinking-reasoning-2"');
      expect(rendered).toContain('id="thinking-reasoning-2"');

      expect(rendered).toContain(
        'id="thinking-body-reasoning-2" class="thinking-body" hx-morph-skip=""',
      );
      expect(rendered).toContain(
        'hx-trigger="toggle[this.closest(&#39;details&#39;).open] once from:&lt;closest details/&gt;" hx-swap="innerHTML"',
      );
      const ids = [...rendered.matchAll(/\bid="([^"]+)"/g)].map(
        (match) => match[1],
      );
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(after).toContain('id="entry-reasoning"');
    expect(html(<Items items={[thinking]} actions={actions} />)).toContain(
      '<section id="turn-reasoning"',
    );
  });

  it.each([false, true])(
    "preserves persisted thinking bodies across refresh with deferred=%s",
    (deferred) => {
      const rendered = html(
        <Item
          item={{
            ...answerItem,
            blocks: [
              {
                kind: "thinking",
                text: deferred ? "" : "Loaded reasoning",
                index: 0,
                deferred,
              },
            ],
          }}
          actions={actions}
        />,
      );
      expect(rendered).toContain(
        'id="thinking-body-a2-0" class="thinking-body" hx-morph-skip=""',
      );
      expect(rendered).toContain(
        deferred ? "Loading thinking..." : "Loaded reasoning",
      );
    },
  );

  it("keys thinking by block and partial timestamp without freezing streamed bodies", () => {
    const renderThinking = (timestamp: string) =>
      html(
        <Item
          item={{
            ...answerItem,
            entryId: "partial",
            timestamp,
            blocks: [0, 1].map((index) => ({
              kind: "thinking",
              text: "Working",
              index,
              deferred: false,
            })),
          }}
          actions={actions}
        />,
      );
    const first = renderThinking("2026-01-05T00:00:00.000Z");
    const second = renderThinking("2026-01-05T00:00:01.000Z");
    expect(first).toContain('id="thinking-partial-1767571200000-0"');
    expect(first).toContain('id="thinking-partial-1767571200000-1"');
    expect(second).toContain('id="thinking-partial-1767571201000-0"');
    expect(first).not.toContain("hx-morph-skip");
  });

  it.each([false, true])(
    "renders source-copy beside assistant history actions (busy: %s)",
    (busy) => {
      const document = rendered(
        <Item
          item={answerItem}
          actions={{
            ...actions,
            busy,
            timestamps: new Set([answerItem.entryId]),
          }}
        />,
      );
      const row = document.querySelector(".history-actions");
      expect(row?.querySelector("[data-copy]")).not.toBeNull();
      expect(row?.querySelector("[data-copy-source]")?.textContent).toBe(
        answerItem.blocks
          .filter((block) => block.kind === "text")
          .map((block) => block.text)
          .join("\n"),
      );
      expect(
        row
          ?.querySelector('[hx-post="/sessions/s1/navigate"]')
          ?.hasAttribute("disabled"),
      ).toBe(busy);
      expect(
        row
          ?.querySelector('[hx-post="/sessions/s1/fork"]')
          ?.hasAttribute("disabled"),
      ).toBe(false);
      const message = document.querySelector(".message-row");
      expect(message?.textContent).toContain(
        "1,200 input · 34 output · 500 cache read",
      );
      expect(message?.querySelector(".transcript-time")).not.toBeNull();
      expect(message?.querySelector("[data-copy]")).toBeNull();
    },
  );

  it.each([{ readOnly: true }, { live: true }])(
    "retains source-copy without mutation controls for %j",
    (mode) => {
      const document = rendered(
        <Item item={answerItem} actions={{ ...actions, ...mode }} />,
      );
      expect(document.querySelector(".history-actions")).toBeNull();
      expect(document.querySelector(".message-row [data-copy]")).not.toBeNull();
    },
  );

  it("shows the streaming model and answer without live token metrics or completed controls", () => {
    const document = rendered(
      <TurnFragment
        items={[{ ...answerItem, entryId: "partial" }]}
        actions={{ ...actions, timestamps: new Set(["partial"]) }}
        status={status}
      />,
    );
    expect(
      document.querySelector(".assistant-message-header")?.textContent,
    ).toBe(answerItem.model);
    expect(document.querySelector(".assistant-blocks")?.textContent).toContain(
      "Done. See app.ts.",
    );
    expect(document.querySelector(".assistant-usage")).toBeNull();
    expect(document.querySelector("[data-copy]")).toBeNull();
    expect(document.querySelector(".transcript-time")).toBeNull();
    expect(document.querySelector(".chat-activity-label")).not.toBeNull();
  });

  it("omits copy controls for streaming and textless answers", () => {
    for (const item of [
      { ...answerItem, entryId: "partial" },
      {
        ...answerItem,
        blocks: [
          { kind: "thinking", text: "private", index: 0, deferred: false },
        ],
      },
    ] satisfies AssistantItem[]) {
      const document = rendered(
        <Item
          item={item}
          actions={{
            ...actions,
            streaming: true,
          }}
        />,
      );
      expect(document.querySelector("[data-copy]")).toBeNull();
    }
  });

  it.each([
    ["empty", []],
    ["whitespace", [{ kind: "text", text: " \n\t " }]],
    [
      "thinking",
      [
        {
          kind: "thinking",
          text: "Private reasoning",
          index: 0,
          deferred: false,
        },
      ],
    ],
    ["tool result", [{ kind: "tool", call: fixtureCalls.editCall }]],
    [
      "tool call",
      [
        {
          kind: "tool",
          call: {
            id: "pending",
            name: "process",
            arguments: {},
            preview: "Starting",
          },
        },
      ],
    ],
  ] satisfies [string, AssistantItem["blocks"]][])(
    "hides history actions on %s assistant output",
    (_label, blocks) => {
      const rendered = html(
        <Item item={{ ...answerItem, blocks }} actions={actions} />,
      );
      expect(rendered).not.toContain('class="history-action"');
    },
  );

  it.each(["", " \n\t"])(
    "keeps blank thinking %j out of assistant rows and yields to the answer",
    (text) => {
      const blank = {
        kind: "thinking",
        text,
        index: 0,
        deferred: false,
      } as const;
      const render = (blocks: AssistantItem["blocks"], running = true) =>
        rendered(
          <TurnFragment
            items={[{ ...answerItem, entryId: "partial", blocks }]}
            actions={actions}
            status={{ ...status, running, tools: [] }}
          />,
        );
      const waiting = render([blank]);
      expect(waiting.querySelector(".assistant-message, details")).toBeNull();
      expect(
        waiting.querySelector('#turn-live > [role="status"]')?.textContent,
      ).toBe("Working");
      const answering = render([blank, ...answerItem.blocks]);
      expect(
        answering.querySelector(".assistant-model-name")?.textContent,
      ).toBe(answerItem.model);
      expect(
        answering.querySelector(".chat-activity, .thinking-card"),
      ).toBeNull();
      expect(
        render([blank], false).querySelector(
          ".chat-activity, .assistant-message",
        ),
      ).toBeNull();
    },
  );

  it.each([false, true])(
    "keeps substantive and deferred thinking controls with live=%s",
    (live) => {
      for (const deferred of [false, true]) {
        const rendered = html(
          <Items
            items={[
              {
                ...answerItem,
                entryId: "partial",
                blocks: [
                  {
                    kind: "thinking",
                    text: deferred ? "" : "Real reasoning",
                    index: 0,
                    deferred,
                  },
                ],
              },
            ]}
            actions={{
              ...actions,
              live,
              streaming: true,
            }}
          />,
        );
        expect(rendered).toContain("<details");
        expect(rendered).toContain("<summary");
        expect(rendered).toContain("card-chevron");
        expect(rendered).toContain(
          deferred
            ? 'hx-get="/sessions/s1/entries/partial/thinking/0"'
            : "Real reasoning",
        );
      }
    },
  );

  it.each(["history", "finished", "running", "read-only", "busy"])(
    "offers actions only on user-facing assistant content in %s rendering",
    (mode) => {
      const items = [
        ...settledItems,
        { ...answerItem, entryId: "empty", blocks: [] },
        {
          ...answerItem,
          entryId: "thinking",
          blocks: [
            { kind: "thinking", text: "Private", index: 0, deferred: true },
          ],
        },
        {
          ...answerItem,
          entryId: "mixed",
          blocks: [
            { kind: "thinking", text: "Private", index: 0, deferred: false },
            { kind: "tool", call: fixtureCalls.editCall },
            { kind: "text", text: "Here is the result." },
          ],
        },
        {
          ...answerItem,
          entryId: "image",
          blocks: [{ kind: "image", index: 0 }],
        },
        answerItem,
      ] satisfies Parameters<typeof Items>[0]["items"];
      const context = {
        ...actions,
        readOnly: mode === "read-only",
        busy: mode === "busy",
      };
      const rendered = html(
        mode === "finished" || mode === "running" ? (
          <TurnFragment
            items={items}
            actions={context}
            status={{ ...status, running: mode === "running" }}
          />
        ) : (
          <Items items={items} actions={context} />
        ),
      );
      for (const operation of ["navigate", "fork"]) {
        const buttons =
          rendered.match(
            new RegExp(
              `<button[^>]*hx-post="/sessions/s1/${operation}"[^>]*>`,
              "g",
            ),
          ) ?? [];
        expect(buttons).toHaveLength(
          mode === "running" || mode === "read-only" ? 0 : 3,
        );
        if (buttons.length > 0) {
          expect(
            buttons.map((button) => /hx-vals="([^"]*)"/.exec(button)?.[1]),
          ).toEqual(
            ["mixed", "image", "a2"].map(
              (id) => `{&quot;entryId&quot;:&quot;${id}&quot;}`,
            ),
          );
          for (const button of buttons) {
            expect(button.includes('disabled=""')).toBe(
              mode === "busy" && operation === "navigate",
            );
          }
        }
      }
    },
  );

  it("cuts a long diff to the row budget, whole files first", () => {
    const cut = html(
      <ToolBody call={fixtureCalls.longDiffCall} actions={actions} />,
    );
    // 210 rows in the first file: 200 kept, and the second file is dropped
    // rather than shown as a torso.
    expect(cut.match(/class="tool-diff-row"/g)).toHaveLength(200);
    expect(cut).not.toContain("src/tail.ts");
    expect(cut).toContain("view full output");
    const full = html(
      <ToolBody call={fixtureCalls.longDiffCall} actions={actions} full />,
    );
    expect(full.match(/class="tool-diff-row"/g)).toHaveLength(211);
    expect(full).toContain("src/tail.ts");
    expect(full).not.toContain("view full output");
  });
});

it.each([true, false])(
  "keeps every message visible between folded activity runs, live=%s",
  (live) => {
    const read = { ...fixtureCalls.editCall, name: "read" };
    const failed = {
      ...fixtureCalls.longTextCall,
      result: { ...required(fixtureCalls.longTextCall.result), isError: true },
    };
    const items: AssistantItem[] = [
      {
        ...answerItem,
        entryId: "start",
        blocks: [
          { kind: "text", text: "Checking" },
          { kind: "tool", call: read },
        ],
      },
      {
        ...answerItem,
        blocks: [
          { kind: "thinking", index: 0, text: "reasoning", deferred: false },
          { kind: "tool", call: failed },
          { kind: "text", text: "Retrying" },
          { kind: "tool", call: { ...fixtureCalls.editCall, id: "other" } },
          { kind: "text", text: "Done" },
        ],
      },
    ];
    const page = rendered(
      <Items items={items} actions={{ ...actions, live }} />,
    );
    expect(
      [...page.querySelectorAll(".process-summary, [data-cite-answer]")].map(
        (node) => node.textContent?.trim(),
      ),
    ).toEqual([
      "Checking",
      "1 read · 1 command · 1 failed · 1s",
      "Retrying",
      "1 edit · 1s",
      "Done",
    ]);
    expect(
      page.querySelectorAll(
        ".process-details[open],.process-body [data-cite-answer]",
      ),
    ).toHaveLength(0);
    expect(page.querySelectorAll(".process-body .tool-card")).toHaveLength(3);
    expect(page.querySelectorAll(".process-body .thinking-card")).toHaveLength(
      1,
    );
    expect(page.querySelectorAll(".assistant-usage")).toHaveLength(2);
    const ids = [...page.querySelectorAll("[id]")].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  },
);

it.each(["error", "aborted"])(
  "keeps %s visible after tool-only activity",
  (stopReason) => {
    const page = rendered(
      <Items
        items={[
          {
            ...answerItem,
            stopReason,
            blocks: [{ kind: "tool", call: fixtureCalls.editCall }],
          },
        ]}
        actions={actions}
      />,
    );
    const statusRow = required(
      page.querySelector(".assistant-error, .assistant-stopped"),
    );
    expect(statusRow.closest("details")).toBeNull();
    expect(
      page.querySelectorAll(".assistant-error, .assistant-stopped"),
    ).toHaveLength(1);
    expect(
      page.querySelectorAll(".process-details:not([open]) .tool-card"),
    ).toHaveLength(1);
  },
);
