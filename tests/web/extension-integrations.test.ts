import type { ScriptedStep } from "@adapters/fake/index";
import type { SessionProcess } from "@core/session-entries";
import { COMPOSER_RECEIPTS } from "@web/composer-submission";
import { ProcessesDialog } from "@web/views/transcript/processes";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { until } from "#/adapters/pi-harness";
import { storedSession, testApp } from "#/web/fixtures/test-app";
import { parseHtml, required } from "#/web/helpers";

// The optional pi-processes and pi-exa integrations, against records in the
// shapes those extensions store: what their cards add to the plain ones, what
// stays whole, and the dialog `/ps` and the shelf button open.

const TS = "2026-12-12T10:00:00.000Z";
const CWD = "/repo/app";

type Tool = {
  id: string;
  name: string;
  arguments: JsonObject;
  text: string;
  details?: JsonValue;
  isError?: boolean;
};

type Update = { id: string; content: string; details: JsonObject };

/** A prompt, one message calling every tool, each result, then the notes. */
function history(tools: Tool[], updates: Update[] = []): SessionEntry[] {
  const at = Date.parse(TS);
  const entries: SessionEntry[] = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: TS,
      message: { role: "user", content: "run it", timestamp: at },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: TS,
      message: {
        role: "assistant",
        content: tools.map((tool) => ({
          type: "toolCall",
          id: tool.id,
          name: tool.name,
          arguments: tool.arguments,
        })),
        api: "openai-responses",
        provider: "fake",
        model: "fake-1",
        usage: {
          input: 10,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: at,
      },
    },
  ];
  const parent = () => entries.at(-1)?.id ?? null;
  for (const tool of tools) {
    entries.push({
      type: "message",
      id: `${tool.id}-result`,
      parentId: parent(),
      timestamp: TS,
      message: {
        role: "toolResult",
        toolCallId: tool.id,
        toolName: tool.name,
        content: [{ type: "text", text: tool.text }],
        isError: tool.isError === true,
        timestamp: at,
        ...(tool.details === undefined ? {} : { details: tool.details }),
      },
    });
  }
  for (const update of updates) {
    entries.push({
      type: "custom_message",
      id: update.id,
      parentId: parent(),
      timestamp: TS,
      customType: "pi-processes:update",
      content: update.content,
      display: true,
      details: update.details,
    });
  }
  return entries;
}

function setUp(
  entries: SessionEntry[],
  options: { enabled?: boolean; script?: ScriptedStep[] } = {},
) {
  const enabled = options.enabled !== false;
  const { app, world, workspace } = testApp({
    delayMs: 1,
    integrations: { processes: enabled, exa: enabled },
    ...(options.script ? { script: () => options.script ?? [] } : {}),
    sessions: [storedSession({ cwd: CWD }, entries)],
  });
  const get = async (path: string) =>
    parseHtml(await (await app.request(path)).text());
  return {
    app,
    get,
    /** One scripted turn, which leaves the session live with its statuses. */
    turn: async () => {
      await workspace.send("s1", "go");
      await until(
        required(world.runtime.get("s1")),
        (snapshot) => !snapshot.status.running,
      );
    },
    page: () => get("/sessions/s1"),
    /** The card body a completed call fetches when it is opened. */
    body: (tool: Tool, full = false) =>
      get(
        `/sessions/s1/entries/${tool.id}-result/tool-result/${tool.id}${full ? "?full=1" : ""}`,
      ),
    /** Whether the agent was handed another prompt. */
    prompts: () =>
      (world.store.get("s1")?.entries ?? []).filter(
        (entry) => entry.type === "message" && entry.message.role === "user",
      ).length,
    submit: (text: string, headers: Record<string, string>) => {
      const form = new FormData();
      form.set("text", text);
      return app.request("/sessions/s1/prompt", {
        method: "POST",
        headers,
        body: form,
      });
    },
  };
}

const LOG = "/tmp/pi-processes-x1/proc_1.log";
const COMMAND = `set -euo pipefail\n${"pnpm exec vitest run tests/release --reporter=dot\n".repeat(6)}node scripts/summarize.ts`;
const OUTPUT = Array.from(
  { length: 30 },
  (_, index) => `line ${String(index + 1)}`,
);
const start: Tool = {
  id: "start",
  name: "process",
  arguments: {
    action: "start",
    name: "checks",
    command: COMMAND,
    completionSummaryFile: "reports/summary.md",
  },
  text: `Started "checks" (proc_1, PID: 4242)\nLog: ${LOG}`,
  details: {
    action: "start",
    success: true,
    message: "Started",
    process: {
      id: "proc_1",
      name: "checks",
      pid: 4242,
      // The extension clips what it reports to 192 bytes.
      command: `${COMMAND.slice(0, 189)}...`,
      startTime: 1000,
      endTime: null,
      status: "running",
      exitCode: null,
      success: null,
    },
  },
};
const output: Tool = {
  id: "output",
  name: "process",
  arguments: { action: "output", id: "checks" },
  text: `"checks" (proc_1) [running]\n${OUTPUT.join("\n")}\n[Output truncated. Retained log: ${LOG}]`,
  // Only the last 20 lines: a preview, not the result.
  details: {
    action: "output",
    success: true,
    message: '"checks" (proc_1) [running]',
    output: OUTPUT.slice(-20),
  },
};
const wait: Tool = {
  id: "wait",
  name: "process",
  arguments: {
    action: "wait",
    id: "checks",
    until: "output",
    pattern: "ready",
    timeoutSeconds: 30,
  },
  text: '"checks" (proc_1) matched "ready" after 2s: ready',
  details: {
    action: "wait",
    success: true,
    message: "matched",
    wait: { reason: "matched", waitedSeconds: 2, line: "ready" },
  },
};
const search: Tool = {
  id: "search",
  name: "pi_exa_search",
  arguments: {
    queries: ["changelog conventions", "semver wording"],
    objective: "Learn how release notes are phrased",
    numResults: 4,
  },
  text: "PARTIAL PREVIEW — more data exists.\n\nSource 1: Keep a Changelog — https://keepachangelog.example/en/\n[Q1] Changelogs are for humans.",
  details: {
    version: 1,
    kind: "search",
    truncated: true,
    overflowPath: "/tmp/pi-exa-evidence-1000/report-a1b2c3/evidence.md",
    sources: [
      {
        url: "https://www.keepachangelog.example/en/",
        title: "Keep a Changelog",
        publishedDate: "2023-03-06",
        status: "ok",
        snippet: "Changelogs are for humans.",
      },
      { url: "https://semver.example/spec", status: "focus_miss" },
    ],
    errors: [
      { index: 2, code: "rate_limited", status: 429, requestId: "req_7H" },
    ],
  },
};
/** Recorded before pi-exa stored structured details. */
const legacySearch: Tool = {
  id: "legacy",
  name: "pi_exa_search",
  arguments: { queries: ["tone"], objective: "Find a style reference" },
  text: "Source 1: https://style.example/notes and /tmp/pi-exa-evidence-1000/old.md",
};

const text = (element: { textContent: string } | null) =>
  element?.textContent.trim();

describe("pi-processes in the transcript", () => {
  it("keeps the whole call and the whole result under a readable header", async () => {
    const { page, body } = setUp(history([start, output, wait]));
    const doc = await page();
    expect(text(doc.querySelector("#tool-start .tool-preview"))).toBe(
      'start "checks"',
    );
    expect(text(doc.querySelector("#tool-wait .tool-preview"))).toBe(
      'wait "checks" until output → matched (2s)',
    );

    const started = await body(start);
    // The arguments, not the 192 bytes the extension reports back.
    expect(
      JSON.parse(required(text(started.querySelector(".tool-input")))),
    ).toEqual(start.arguments);
    // Relative to the session's folder, as the extension resolved it.
    expect(
      started
        .querySelector(".tool-extension [data-file-path]")
        ?.getAttribute("data-file-path"),
    ).toBe(`${CWD}/reports/summary.md`);

    const printed = await body(output);
    // All thirty lines and the notice, not the 20-line preview in `details`.
    expect(printed.querySelector(".tool-output-text")?.textContent).toBe(
      output.text,
    );
    expect(
      printed.querySelector(`.tool-output-text [data-file-path="${LOG}"]`),
    ).not.toBeNull();
    expect(
      JSON.parse(
        required(text((await body(wait)).querySelector(".tool-input"))),
      ),
    ).toEqual(wait.arguments);
  });

  it("labels the end-of-process note from its record and keeps its report plain text", async () => {
    const report =
      'Process "checks" (proc_1) failed with exit code 1.\n\nRecent output:\n# not a heading <b>nor bold</b>\nsee https://ci.example/run/7';
    const details = {
      processId: "proc_1",
      processName: "checks",
      command: COMMAND,
      runtime: "5s",
    };
    const { page } = setUp(
      history(
        [start],
        [
          {
            id: "failed",
            content: report,
            details: {
              ...details,
              status: "exited",
              exitCode: 1,
              success: false,
            },
          },
          {
            id: "killed",
            content: "Terminated.",
            details: {
              ...details,
              status: "killed",
              exitCode: null,
              success: false,
            },
          },
          {
            id: "passed",
            content: "Done.",
            details: {
              ...details,
              status: "exited",
              exitCode: 0,
              success: true,
            },
          },
        ],
      ),
    );
    const doc = await page();
    const header = (id: string) =>
      [
        ...required(doc.querySelector(`#entry-${id} .note-header`)).children,
      ].map((part) => `${part.className}: ${part.textContent}`);
    expect(header("failed").slice(0, 3)).toEqual([
      "note-type: checks",
      "tool-badge is-error: exited (1)",
      "tool-meta: 5s",
    ]);
    expect(header("killed")[1]).toBe("tool-badge is-warn: terminated");
    expect(header("passed")[1]).toBe("tool-badge is-ok: completed");

    const body = required(doc.querySelector("#entry-failed .note-body"));
    expect(body.querySelector("pre")?.textContent).toBe(report);
    expect(body.querySelector("b, h1")).toBeNull();
    expect(body.querySelector("a")?.getAttribute("href")).toBe(
      "https://ci.example/run/7",
    );
    // The id and the whole command stay one disclosure away.
    expect(
      JSON.parse(
        required(text(doc.querySelector("#entry-failed .note-details-text"))),
      ),
    ).toMatchObject({ processId: "proc_1", command: COMMAND });
  });
});

describe("pi-exa in the transcript", () => {
  it("summarises a structured result above the evidence the model read", async () => {
    const { page, body } = setUp(history([search]));
    const header = required(
      (await page()).querySelector("#tool-search .tool-header"),
    );
    expect(text(header.querySelector(".tool-name"))).toBe("exa search");
    expect(text(header.querySelector(".tool-preview"))).toBe(
      "changelog conventions · semver wording",
    );
    expect(
      [...header.querySelectorAll(".tool-badge")].map((badge) => text(badge)),
    ).toEqual(["2 sources", "partial"]);

    const doc = await body(search);
    expect(
      JSON.parse(required(text(doc.querySelector(".tool-input")))),
    ).toEqual(search.arguments);
    expect(text(doc.querySelector(".exa-error"))).toBe(
      "#2 rate_limited (429) · request req_7H",
    );
    expect(
      doc
        .querySelector(".tool-extension > [data-file-path]")
        ?.getAttribute("data-file-path"),
    ).toBe("/tmp/pi-exa-evidence-1000/report-a1b2c3/evidence.md");
    const [first, second] = doc.querySelectorAll(".exa-source");
    const link = required(first?.querySelector("a"));
    expect(text(link)).toBe("Keep a Changelog");
    expect(link.getAttribute("href")).toBe(
      "https://www.keepachangelog.example/en/",
    );
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(text(required(first).querySelector(".tool-meta"))).toBe(
      "keepachangelog.example · 2023-03-06",
    );
    expect(text(required(first).querySelector(".exa-source-excerpt"))).toBe(
      "Changelogs are for humans.",
    );
    // Without a title the address names the source; a miss is not a failure.
    expect(text(required(second).querySelector("a"))).toBe(
      "https://semver.example/spec",
    );
    expect(text(required(second).querySelector(".tool-badge.is-warn"))).toBe(
      "focus miss",
    );
    expect(doc.querySelector(".tool-output-text")?.textContent).toBe(
      search.text,
    );
  });

  it("leaves a result without structured details the plain card", async () => {
    const { page, body } = setUp(history([legacySearch]));
    const header = required(
      (await page()).querySelector("#tool-legacy .tool-header"),
    );
    expect(text(header.querySelector(".tool-name"))).toBe("pi_exa_search");
    expect(header.querySelector(".tool-badge")).toBeNull();
    const doc = await body(legacySearch);
    expect(doc.querySelector(".tool-extension")).toBeNull();
    expect(doc.querySelector(".tool-output-text")?.textContent).toBe(
      legacySearch.text,
    );
    expect(
      doc.querySelector('a[href="https://style.example/notes"]'),
    ).not.toBeNull();
  });
});

describe("a long result of an integrated tool", () => {
  const notice = "[Output truncated. Retained log: /tmp/pi-processes-x1/p.log]";
  const long = `${"0123456789abcdef\n".repeat(1200)}${notice}`;
  it.each([
    ["process", { ...output, text: long }],
    ["pi-exa", { ...search, text: long }],
  ])(
    "is cut to the budget for %s, with the rest one request away",
    async (_, tool) => {
      const { body } = setUp(history([tool]));
      const cut = await body(tool);
      expect(cut.querySelector(".tool-output-text")?.textContent).toBe(
        long.slice(0, 16 * 1024),
      );
      expect(
        cut.querySelector(".tool-output-link")?.getAttribute("hx-get"),
      ).toBe(
        `/sessions/s1/entries/${tool.id}-result/tool-result/${tool.id}?full=1`,
      );
      const whole = await body(tool, true);
      expect(whole.querySelector(".tool-output-text")?.textContent).toBe(long);
      expect(whole.querySelector(".tool-output-link")).toBeNull();
      // What the extension added stays with the full result.
      expect(whole.querySelector(".tool-extension") === null).toBe(
        tool.name === "process",
      );
    },
  );
});

describe("the processes dialog", () => {
  const processes = [
    { id: "proc_1", name: "server", status: "running", pid: 4242 },
    { id: "proc_2", name: "checks", status: "exited", success: true },
    {
      id: "proc_3",
      name: "lint",
      status: "exited",
      success: false,
      exitCode: 1,
    },
    { id: "proc_4", name: "docs", status: "killed", success: false },
    // Ended, but nothing recorded how: not a failure.
    { id: "proc_5", name: "build", status: "exited" },
    { id: "proc_6", name: "sync", status: "unknown" },
  ].map(
    (process) =>
      ({
        command: `run ${process.name}`,
        exitCode: null,
        success: null,
        ...process,
      }) as SessionProcess,
  );
  const rendered = (node: unknown) => parseHtml(String(node));
  const dialog = (props: { count?: string; processes?: SessionProcess[] }) =>
    rendered(
      ProcessesDialog({ sessionId: "s1", cwd: CWD, processes, ...props }),
    );

  it("says what the history records, and counts only what the extension counts", () => {
    const doc = dialog({});
    expect(
      [...doc.querySelectorAll("summary .tool-badge")].map(
        (badge) => `${badge.className}: ${badge.textContent}`,
      ),
    ).toEqual([
      "tool-badge is-neutral: last seen running",
      "tool-badge is-ok: completed",
      "tool-badge is-error: exited (1)",
      "tool-badge is-warn: terminated",
      "tool-badge is-neutral: exited",
      "tool-badge is-neutral: unknown",
    ]);
    // A running record is history, so nothing here adds up to a live count.
    expect(text(doc.querySelector("h2"))).toBe("Background processes");
    expect(
      text(dialog({ count: "2 procs" }).querySelector("h2 .tool-badge")),
    ).toBe("2 procs");
    expect(
      text(dialog({ processes: [] }).querySelector(".extension-dialog-body")),
    ).toBe("No background processes are recorded in this conversation.");
  });

  it("keeps a row compact, with the record inside it", () => {
    const doc = dialog({
      processes: [
        {
          ...required(processes[0]),
          runtime: "3m 41s",
          completionSummaryFile: "reports/summary.md",
          recentOutput: ["ready <b>on</b> https://localhost.example:4173/"],
        },
      ],
    });
    const row = required(doc.querySelector("details"));
    expect(row.hasAttribute("open")).toBe(false);
    expect(text(row.querySelector("summary"))).toBe(
      "serverlast seen running3m 41s",
    );
    const record = required(row.querySelector(".process-record"));
    expect(text(record.firstElementChild)).toBe("proc_1 · PID 4242");
    expect(text(record.querySelector("pre"))).toBe("run server");
    expect(
      record.querySelector("[data-file-path]")?.getAttribute("data-file-path"),
    ).toBe(`${CWD}/reports/summary.md`);
    expect(record.textContent).toContain("Recent output");
    expect(record.querySelector("b")).toBeNull();
    expect(record.querySelector("pre a")?.getAttribute("href")).toBe(
      "https://localhost.example:4173/",
    );
  });

  it("closes natively and refreshes its panel in place", () => {
    const doc = dialog({});
    const modal = required(doc.querySelector("dialog"));
    expect(modal.hasAttribute("data-modal")).toBe(true);
    expect(
      text(doc.getElementById(required(modal.getAttribute("aria-labelledby")))),
    ).toBe("Background processes");
    expect(
      text(doc.querySelector('form[method="dialog"] button[type="submit"]')),
    ).toBe("Close");
    const refresh = required(doc.querySelector("[hx-get]"));
    expect(text(refresh)).toBe("Refresh");
    // The panel, not the dialog: it stays the same modal, with its opener.
    expect(
      ["hx-get", "hx-select", "hx-target", "hx-swap"].map((name) =>
        refresh.getAttribute(name),
      ),
    ).toEqual([
      "/sessions/s1/processes",
      "#processes-panel",
      "#processes-panel",
      "outerHTML",
    ]);
    expect(refresh.id).not.toBe("");
    expect(doc.querySelector("#processes-panel")).not.toBeNull();
  });
});

describe("/ps and the shelf button", () => {
  const live: ScriptedStep[] = [
    { status: "processes", statusText: "2 procs" },
    { status: "checks", statusText: "14/20" },
    { text: "ok" },
  ];

  it("opens the same dialog from the command and from the shelf, without a turn", async () => {
    const { turn, page, get, submit, prompts } = setUp(history([start]), {
      script: live,
    });
    await turn();
    const sent = prompts();

    const line = required(
      (await page()).querySelector("#shelf .extension-status-line"),
    );
    const button = required(line.querySelector("button"));
    expect(button.getAttribute("aria-label")).toBe(
      "Background processes: 2 procs",
    );
    expect(
      ["hx-get", "hx-target", "hx-swap"].map((name) =>
        button.getAttribute(name),
      ),
    ).toEqual(["/sessions/s1/processes", "#dialogs", "innerHTML"]);
    expect(button.id).not.toBe("");
    // The count is the button; the other statuses stay text.
    expect(text(line.querySelector(".extension-status-text"))).toBe("14/20");
    expect(line.getAttribute("aria-label")).toBe("2 procs · 14/20");

    const receipt = await submit(" /ps ", { [COMPOSER_RECEIPTS]: "1" });
    expect(
      (await receipt.text())
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row) as unknown),
    ).toEqual([{ accepted: true, dialog: "/sessions/s1/processes" }]);
    expect(prompts()).toBe(sent);

    const doc = await get("/sessions/s1/processes");
    // The extension's own count, and the folder its paths are relative to.
    expect(text(doc.querySelector("h2 .tool-badge"))).toBe("2 procs");
    expect(text(doc.querySelector("details .note-type"))).toBe("checks");
    expect(
      doc.querySelector("[data-file-path]")?.getAttribute("data-file-path"),
    ).toBe(`${CWD}/reports/summary.md`);
  });

  it("answers a page without receipts with the dialog itself", async () => {
    const { submit, prompts } = setUp(history([start]));
    const response = await submit("/ps", { "HX-Request": "true" });
    expect(response.headers.get("X-Web-Pi-Submission")).toBe("accepted");
    expect(response.headers.get("HX-Retarget")).toBe("#dialogs");
    expect(response.headers.get("HX-Reswap")).toBe("innerHTML");
    expect(
      parseHtml(await response.text()).querySelector("dialog #processes-panel"),
    ).not.toBeNull();
    expect(prompts()).toBe(1);
  });

  it("leaves the command to the agent when it is more than the bare command", async () => {
    const { submit, prompts } = setUp(history([start]));
    const receipt = await submit("/ps now", { [COMPOSER_RECEIPTS]: "1" });
    expect(await receipt.text()).toBe('{"accepted":true}\n');
    expect(prompts()).toBe(2);
  });
});

describe("without the extensions loaded", () => {
  it("renders plain cards and notes, and offers no dialog", async () => {
    const { turn, app, page, body, submit, prompts } = setUp(
      history(
        [start, search],
        [
          {
            id: "ended",
            content: "Done.",
            details: {
              processId: "proc_1",
              processName: "checks",
              command: COMMAND,
              status: "exited",
              exitCode: 0,
              success: true,
              runtime: "5s",
            },
          },
        ],
      ),
      {
        enabled: false,
        script: [
          { status: "processes", statusText: "2 procs" },
          { text: "ok" },
        ],
      },
    );
    await turn();
    const doc = await page();
    expect(text(doc.querySelector("#tool-search .tool-name"))).toBe(
      "pi_exa_search",
    );
    expect(doc.querySelector(".tool-badge")).toBeNull();
    expect(text(doc.querySelector("#entry-ended .note-type"))).toBe(
      "pi-processes:update",
    );
    expect((await body(start)).querySelector(".tool-extension")).toBeNull();
    expect((await body(search)).querySelector(".tool-extension")).toBeNull();
    // The status is one more status, not a button.
    const line = required(doc.querySelector("#shelf .extension-status-line"));
    expect(line.querySelector("button")).toBeNull();
    expect(text(line)).toBe("2 procs");

    const sent = prompts();
    const receipt = await submit("/ps", { [COMPOSER_RECEIPTS]: "1" });
    expect(await receipt.text()).toBe('{"accepted":true}\n');
    expect(prompts()).toBe(sent + 1);

    const refused = await app.request("/sessions/s1/processes", {
      headers: { "HX-Request": "true" },
    });
    expect(await refused.text()).toBe("");
    expect(refused.headers.get("HX-Reswap")).toBe("none");
    expect(refused.headers.get("HX-Trigger")).toContain(
      "Background processes are not available here.",
    );
  });
});
