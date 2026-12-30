import {
  extensionHistory,
  PROCESS_COMMAND,
  processStart,
  type ProcessNotice,
  type ToolExample,
} from "@adapters/fake/extension-history";
import { userEntry, type ScriptedStep } from "@adapters/fake/index";
import { COMPOSER_RECEIPTS } from "@web/composer-submission";
import type { Document, Element } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { until } from "#/adapters/pi-harness";
import { storedSession, testApp } from "#/web/fixtures/test-app";
import { parseHtml, required } from "#/web/helpers";

// The optional pi-processes and pi-exa integrations, against records in the
// shapes those extensions store: what their cards add to the plain ones, what
// stays whole, and the dialog `/ps` and the shelf button open.

const CWD = "/repo/app";
const DIALOG = "/sessions/s1/processes";
const live: ScriptedStep[] = [
  { status: "processes", statusText: "2 procs" },
  { status: "checks", statusText: "14/20" },
  { text: "ok" },
];

function setUp(
  tools: ToolExample[],
  options: {
    enabled?: boolean;
    inspectionOnly?: boolean;
    notices?: ProcessNotice[];
  } = {},
) {
  const { enabled = false, notices, inspectionOnly = false } = options;
  const entries = [
    userEntry("u1", null, "run it"),
    ...extensionHistory("a1", "u1", tools, notices),
  ];
  const { app, world, workspace } = testApp({
    delayMs: 1,
    commands: enabled ? [PROCESS_COMMAND] : [],
    script: () => live,
    sessions: [storedSession({ cwd: CWD, inspectionOnly }, entries)],
  });
  const get = async (path: string) =>
    parseHtml(await (await app.request(path)).text());
  return {
    app,
    world,
    workspace,
    get,
    dialog: () => get(DIALOG),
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
    body: (tool: ToolExample, full = false) =>
      get(
        `/sessions/s1/entries/${tool.id}-result/tool-result/${tool.id}${full ? "?full=1" : ""}`,
      ),
    /** Whether the agent was handed another prompt. */
    prompts: () =>
      (world.store.get("s1")?.entries ?? []).filter(
        (entry) => entry.type === "message" && entry.message.role === "user",
      ).length,
    submit: (
      text: string,
      headers: Record<string, string> = { [COMPOSER_RECEIPTS]: "1" },
    ) => {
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
const OUTPUT = [
  ...Array.from({ length: 29 }, (_, index) => `line ${String(index + 1)}`),
  "ready <b>on</b> https://localhost.example:4173/",
];
const start = processStart("start", {
  id: "proc_1",
  name: "checks",
  command: COMMAND,
  pid: 4242,
  startTime: 1000,
  log: LOG,
  completionSummaryFile: "reports/summary.md",
});
const output: ToolExample = {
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
const wait: ToolExample = {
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
    message: '"checks" (proc_1) matched "ready" after 2s: ready',
    wait: { reason: "matched", waitedSeconds: 2, line: "ready" },
  },
};
const failedKill: ToolExample = {
  id: "kill",
  name: "process",
  arguments: { action: "kill", id: "proc_1" },
  text: "Could not confirm termination",
  details: {
    action: "kill",
    success: false,
    message: "Could not confirm termination",
  },
};
const passed: ProcessNotice = {
  processId: "proc_1",
  processName: "checks",
  command: COMMAND,
  status: "exited",
  success: true,
  exitCode: 0,
  runtime: "5s",
  content: 'Process "checks" (proc_1) completed successfully after 5s.',
};
const search: ToolExample = {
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
const legacySearch: ToolExample = {
  id: "legacy",
  name: "pi_exa_search",
  arguments: { queries: ["tone"], objective: "Find a style reference" },
  text: "Source 1: https://style.example/notes and /tmp/pi-exa-evidence-1000/old.md",
};

function text(root: Document | Element, selector: string) {
  return required(root.querySelector(selector)).textContent.trim();
}

function filePath(root: Document | Element, selector = "[data-file-path]") {
  return required(root.querySelector(selector)).getAttribute("data-file-path");
}

describe("pi-processes in the transcript", () => {
  it("keeps the whole call and the whole result under a readable header", async () => {
    const { page, body } = setUp([start, output, wait]);
    const doc = await page();
    expect(text(doc, "#tool-a1--start .tool-preview")).toBe('start "checks"');
    expect(text(doc, "#tool-a1--wait .tool-preview")).toBe(
      'wait "checks" until output → matched (2s)',
    );

    const started = await body(start);
    // The arguments, not the 192 bytes the extension reports back.
    expect(JSON.parse(text(started, ".tool-input"))).toEqual(start.arguments);
    expect(filePath(started, ".tool-extension [data-file-path]")).toBe(
      `${CWD}/reports/summary.md`,
    );

    const printed = await body(output);
    // All thirty lines and the notice, not the 20-line preview in `details`.
    expect(printed.querySelector(".tool-output-text")?.textContent).toBe(
      output.text,
    );
    expect(
      printed.querySelector(`.tool-output-text [data-file-path="${LOG}"]`),
    ).not.toBeNull();
    expect(JSON.parse(text(await body(wait), ".tool-input"))).toEqual(
      wait.arguments,
    );
  });

  it.each([true, false])(
    "marks a structured failure independently of /ps (enabled: %s)",
    async (enabled) => {
      const { page, body } = setUp([failedKill], { enabled });
      const card = required((await page()).querySelector("#tool-a1--kill"));
      const pending = required(card.querySelector(".tool-deferred-output"));
      const result = await body(failedKill);
      const output = required(result.querySelector(".tool-output"));
      for (const element of [card, pending, output]) {
        expect(element.classList.contains("is-error")).toBe(true);
      }
      expect(text(result, ".tool-output-text")).toBe(failedKill.text);
    },
  );

  it("labels end-of-process notes and keeps the report plain text", async () => {
    const report =
      'Process "checks" (proc_1) failed with exit code 1 after 5s.\n\nRecent output:\n# not a heading <b>nor bold</b>\nsee https://ci.example/run/7';
    const notices: ProcessNotice[] = [
      { ...passed, success: false, exitCode: 1, content: report },
      {
        ...passed,
        processId: "proc_2",
        status: "killed",
        success: false,
        exitCode: null,
        content: 'Process "checks" (proc_2) was terminated after 5s.',
      },
      {
        ...passed,
        processId: "proc_3",
        content: 'Process "checks" (proc_3) completed successfully after 5s.',
      },
    ];
    const doc = await setUp([start], { notices }).page();
    const failed = required(doc.querySelector("#entry-update-proc_1"));
    expect(text(failed, ".note-type")).toBe("checks");
    expect(text(failed, ".tool-badge.is-error")).toBe("exited (1)");
    expect(text(failed, ".tool-meta")).toBe("5s");
    expect(text(doc, "#entry-update-proc_2 .tool-badge.is-warn")).toBe(
      "terminated",
    );
    expect(text(doc, "#entry-update-proc_3 .tool-badge.is-ok")).toBe(
      "completed",
    );

    const body = required(failed.querySelector(".note-body"));
    expect(body.querySelector("pre")?.textContent).toBe(report);
    expect(body.querySelector("b, h1")).toBeNull();
    expect(body.querySelector("a")?.getAttribute("href")).toBe(
      "https://ci.example/run/7",
    );
    // The id and the whole command stay one disclosure away.
    expect(JSON.parse(text(failed, ".note-details-text"))).toMatchObject({
      processId: "proc_1",
      command: COMMAND,
    });
  });
});

describe("pi-exa in the transcript", () => {
  it("summarises a structured result above the evidence the model read", async () => {
    const { page, body } = setUp([search]);
    const header = required(
      (await page()).querySelector("#tool-a1--search .tool-header"),
    );
    expect(text(header, ".tool-name")).toBe("exa search");
    expect(text(header, ".tool-preview")).toBe(
      "changelog conventions · semver wording",
    );
    expect(
      [...header.querySelectorAll(".tool-badge")].map(
        (badge) => badge.textContent,
      ),
    ).toEqual(["2 sources", "partial"]);

    const doc = await body(search);
    expect(JSON.parse(text(doc, ".tool-input"))).toEqual(search.arguments);
    expect(text(doc, ".exa-error")).toBe(
      "#2 rate_limited (429) · request req_7H",
    );
    expect(filePath(doc, ".tool-extension [data-file-path]")).toBe(
      "/tmp/pi-exa-evidence-1000/report-a1b2c3/evidence.md",
    );
    const [first, second] = doc.querySelectorAll(".exa-source");
    const link = required(first?.querySelector("a"));
    expect(link.textContent).toBe("Keep a Changelog");
    expect(link.getAttribute("href")).toBe(
      "https://www.keepachangelog.example/en/",
    );
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(text(required(first), ".tool-meta")).toBe(
      "keepachangelog.example · 2023-03-06",
    );
    expect(text(required(first), ".exa-source-excerpt")).toBe(
      "Changelogs are for humans.",
    );
    // Without a title the address names the source; a miss is not a failure.
    expect(text(required(second), "a")).toBe("https://semver.example/spec");
    expect(text(required(second), ".tool-badge.is-warn")).toBe("focus miss");
    expect(doc.querySelector(".tool-output-text")?.textContent).toBe(
      search.text,
    );
  });

  it("keeps fetch outcomes and structured errors even when the tool failed", async () => {
    const url = "https://example.org/archived";
    const fetch: ToolExample = {
      id: "fetch",
      name: "pi_exa_fetch",
      arguments: { urls: [url] },
      text: "Fetch failed",
      isError: true,
      details: {
        version: 1,
        kind: "fetch",
        sources: [{ url, status: "error" }],
        errors: [{ code: "timeout" }],
      },
    };
    const { page, body } = setUp([fetch]);
    expect(text(await page(), "#tool-a1--fetch .tool-name")).toBe("exa fetch");
    const doc = await body(fetch);
    expect(text(doc, ".exa-error")).toBe("timeout");
    expect(text(doc, ".exa-source .tool-badge")).toBe("failed");
    expect(text(doc, ".tool-output-text")).toBe(fetch.text);
  });

  it("leaves a result without structured details the plain card", async () => {
    const { page, body } = setUp([legacySearch]);
    const header = required(
      (await page()).querySelector("#tool-a1--legacy .tool-header"),
    );
    expect(text(header, ".tool-name")).toBe("pi_exa_search");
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
      const { body } = setUp([tool]);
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
  it("shows the saved command, relative summary and only details.output for a last-seen start", async () => {
    const doc = await setUp([start, output, wait, failedKill], {
      enabled: true,
    }).dialog();
    expect(text(doc, "h2")).toBe("Background processes");
    const row = required(doc.querySelector("details"));
    expect(row.hasAttribute("open")).toBe(false);
    expect(text(row, "summary .note-type")).toBe("checks");
    expect(text(row, "summary .is-neutral")).toBe("last seen running");
    const record = required(row.querySelector(".process-record"));
    expect(text(record, ".tool-meta")).toBe("proc_1 · PID 4242");
    expect(text(record, "pre")).toBe(COMMAND);
    expect(filePath(record)).toBe(`${CWD}/reports/summary.md`);
    expect(record.textContent).toContain("Recent output");
    expect(text(record, "pre:last-child")).toBe(OUTPUT.slice(-20).join("\n"));
    expect(record.querySelector("b")).toBeNull();
    expect(record.querySelector("pre a")?.getAttribute("href")).toBe(
      "https://localhost.example:4173/",
    );
  });

  it.each([
    [
      "wait",
      'Process "checks" (proc_1) completed successfully after 3s.',
      "ok",
      "completed",
    ],
    [
      "wait",
      'Process "checks" (proc_1) failed with exit code 7 after 3s.',
      "error",
      "exited (7)",
    ],
    ["kill", 'Terminated "checks" (proc_1)', "warn", "terminated"],
    ["kill", 'Process "checks" (proc_1) already killed', "warn", "terminated"],
    ["kill", 'Process "checks" (proc_1) already exited', "neutral", "exited"],
  ])(
    "uses explicit %s results without an automatic notice: %s",
    async (action, message, tone, label) => {
      const result: ToolExample = {
        id: "end",
        name: "process",
        arguments: { action, id: "proc_1" },
        text: message,
        details: {
          action,
          message,
          success: true,
          ...(action === "wait"
            ? { wait: { reason: "exited", waitedSeconds: 3 } }
            : {}),
        },
      };
      const { page, dialog } = setUp([start, result], { enabled: true });
      const doc = await dialog();
      expect(text(doc, `summary .tool-badge.is-${tone}`)).toBe(label);
      if (action === "wait") expect(text(doc, "summary .tool-meta")).toBe("3s");
      // A successful wait is not a failed tool call even if the command failed.
      const card = required((await page()).querySelector("#tool-a1--end"));
      expect(card.classList.contains("is-error")).toBe(false);
    },
  );

  it("closes natively and refreshes its panel in place even with empty history", async () => {
    const doc = await setUp([search], { enabled: true }).dialog();
    expect(text(doc, ".extension-dialog-body")).toBe(
      "No background processes are recorded in this conversation.",
    );
    const modal = required(doc.querySelector("dialog"));
    expect(modal.hasAttribute("data-modal")).toBe(true);
    expect(
      text(doc, `#${required(modal.getAttribute("aria-labelledby"))}`),
    ).toBe("Background processes");
    expect(text(doc, 'form[method="dialog"] button[type="submit"]')).toBe(
      "Close",
    );
    const refresh = required(doc.querySelector("[hx-get]"));
    expect(refresh.textContent).toBe("Refresh");
    // Refresh updates the heading and history without replacing the focused button.
    expect(
      ["hx-get", "hx-select", "hx-target", "hx-swap"].map((name) =>
        refresh.getAttribute(name),
      ),
    ).toEqual([DIALOG, "#processes-panel", "#processes-panel", "outerHTML"]);
    expect(refresh.id).not.toBe("");
    const panel = required(doc.querySelector("#processes-panel"));
    expect(panel.contains(refresh)).toBe(false);
    expect(panel.querySelector("#processes-title")).not.toBeNull();
    expect(panel.querySelector(".extension-dialog-body")).not.toBeNull();
  });
});

describe("/ps and the shelf button", () => {
  it("opens the same dialog from the command and from the shelf, without a turn", async () => {
    const { turn, page, dialog, submit, prompts, workspace } = setUp([start], {
      enabled: true,
    });
    const history = vi.spyOn(workspace, "sessionProcesses");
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
    ).toEqual([DIALOG, "#dialogs", "innerHTML"]);
    expect(button.id).not.toBe("");
    // The count is the button; the other statuses stay text.
    expect(text(line, ".extension-status-text")).toBe("14/20");
    expect(line.getAttribute("aria-label")).toBe("2 procs · 14/20");

    const receipt = await submit(" /ps ");
    expect(await receipt.json()).toEqual({ accepted: true, dialog: DIALOG });
    expect(prompts()).toBe(sent);

    expect(history).not.toHaveBeenCalled();
    const doc = await dialog();
    expect(history).toHaveBeenCalledOnce();
    // The extension's own count, and the folder its paths are relative to.
    expect(text(doc, "h2 .tool-badge")).toBe("Live: 2 procs");
    expect(text(doc, ".extension-dialog-heading p")).toBe(
      "History for this conversation. Status reflects the last recorded update.",
    );
    expect(text(doc, "details .note-type")).toBe("checks");
    expect(filePath(doc)).toBe(`${CWD}/reports/summary.md`);
    expect(text(doc, "summary .is-neutral")).toBe("last seen running");
  });

  it("answers a page without receipts with the dialog itself", async () => {
    const { submit, prompts, workspace } = setUp([start], { enabled: true });
    const history = vi.spyOn(workspace, "sessionProcesses");
    const response = await submit("/ps", { "HX-Request": "true" });
    expect(response.headers.get("X-Web-Pi-Submission")).toBe("accepted");
    expect(response.headers.get("HX-Retarget")).toBe("#dialogs");
    expect(response.headers.get("HX-Reswap")).toBe("innerHTML");
    expect(
      parseHtml(await response.text()).querySelector("dialog #processes-panel"),
    ).not.toBeNull();
    expect(prompts()).toBe(1);
    expect(history).toHaveBeenCalledOnce();
  });

  it("leaves the command to the agent when it is more than the bare command", async () => {
    const { submit, prompts } = setUp([start], { enabled: true });
    const receipt = await submit("/ps now");
    expect(await receipt.text()).toBe('{"accepted":true}\n');
    expect(prompts()).toBe(2);
  });
});

describe("without the extensions loaded", () => {
  it("keeps rich history in a live session but offers no dialog", async () => {
    const { turn, app, page, body, submit, prompts } = setUp([start, search], {
      enabled: false,
      notices: [passed],
    });
    await turn();
    const doc = await page();
    expect(text(doc, "#tool-a1--search .tool-name")).toBe("exa search");
    expect(text(doc, "#entry-update-proc_1 .note-type")).toBe("checks");
    expect(filePath(await body(start), ".tool-extension button")).toBe(
      `${CWD}/reports/summary.md`,
    );
    expect((await body(search)).querySelectorAll(".exa-source")).toHaveLength(
      2,
    );
    // The status is one more status, not a button.
    const line = required(doc.querySelector("#shelf .extension-status-line"));
    expect(line.querySelector("button")).toBeNull();
    expect(line.textContent).toContain("2 procs");

    const sent = prompts();
    const receipt = await submit("/ps");
    expect(await receipt.text()).toBe('{"accepted":true}\n');
    expect(prompts()).toBe(sent + 1);

    const refused = await app.request(DIALOG, {
      headers: { "HX-Request": "true" },
    });
    expect(await refused.text()).toBe("");
    expect(refused.headers.get("HX-Reswap")).toBe("none");
    expect(refused.headers.get("HX-Trigger")).toContain(
      "Background processes are not available here.",
    );
  });
});

it("projects completed and partial calls in the live tail without command discovery", async () => {
  const { world, workspace } = setUp([start, search], { notices: [passed] });
  const session = await world.runtime.open({ sessionId: "s1" });
  const commands = vi.spyOn(session, "commands");
  const [partial] = extensionHistory("pending", "update-proc_1", [
    wait,
    search,
  ]);
  if (partial?.type !== "message" || partial.message.role !== "assistant")
    throw new Error("Expected assistant");
  vi.spyOn(session, "snapshot").mockReturnValue({
    ...session.snapshot(),
    turnStart: 1,
    partial: partial.message,
    partialArguments: { "1": '{"queries":' },
  });
  expect((await workspace.viewSession("s1"))?.turn).toMatchObject([
    {
      blocks: [
        { call: { process: { action: "start" } } },
        { call: { exa: { truncated: true } } },
      ],
    },
    { processUpdate: { processName: "checks" } },
    {
      entryId: "partial",
      blocks: [
        { call: { process: { action: "wait" } } },
        { call: { exa: { tool: "search" }, partialArguments: '{"queries":' } },
      ],
    },
  ]);
  expect(commands).not.toHaveBeenCalled();
});

it.each([false, true])(
  "renders cold saved history, earlier pages, observations and deferred bodies without discovery (inspection: %s)",
  async (inspectionOnly) => {
    const child: ToolExample = {
      id: "child",
      name: "subagent",
      arguments: { calls: [{ agent: "reader", prompt: "Check" }] },
      text: "raw child response",
      details: {
        kind: "pi-subagent",
        results: [
          {
            agent: "reader",
            exitCode: 0,
            messages: [
              {
                role: "assistant",
                content: [{ type: "text", text: "child answer" }],
              },
            ],
          },
        ],
      },
    };
    const { app, page, body, get, world } = setUp([start, search, child], {
      inspectionOnly,
      notices: [passed],
    });
    const commands = vi.spyOn(world.resources, "commands");
    const models = vi.spyOn(world.models, "list");
    const available = vi.spyOn(world.models, "listAvailable");
    const open = vi.spyOn(world.runtime, "open");
    const check = (doc: Document) => {
      expect(text(doc, "#tool-a1--search .tool-name")).toBe("exa search");
      expect(text(doc, "#tool-a1--start .tool-preview")).toBe('start "checks"');
      expect(text(doc, "#tool-a1--child .subagent-name")).toContain("reader");
      expect(text(doc, "#entry-update-proc_1 .note-type")).toBe("checks");
      expect(doc.querySelector("#processes-open")).toBeNull();
    };
    if (inspectionOnly) {
      const doc = await page();
      check(doc);
      expect(doc.querySelector("#composer-processes")).toBeNull();
      expect((await app.request(DIALOG)).status).toBe(403);
    }
    for (const full of [false, true]) {
      expect(text(await body(child, full), ".subagent-body")).toContain(
        "child answer",
      );
      expect(filePath(await body(start, full), ".tool-extension button")).toBe(
        `${CWD}/reports/summary.md`,
      );
      expect(
        (await body(search, full)).querySelectorAll(".exa-source"),
      ).toHaveLength(2);
    }
    required(world.store.get("s1")).entries.push(
      userEntry("next", "update-proc_1", "continue"),
    );
    check(await get("/sessions/s1/earlier?before=next"));
    check(await get("/sessions/s1/saved?revision=old&leaf=u1&contentLeaf=u1"));
    expect(commands).not.toHaveBeenCalled();
    expect(models).not.toHaveBeenCalled();
    expect(available).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  },
);

it("does not claim another extension's /ps or a duplicate alias", async () => {
  const { world, submit, prompts, app } = setUp([start]);
  vi.spyOn(world.resources, "commands").mockResolvedValue([
    { name: "ps", source: "extension", description: "Other" },
    { name: "ps:2", source: "extension", description: "Processes" },
  ]);
  expect(await (await app.request(DIALOG)).text()).not.toContain(
    "processes-panel",
  );
  expect(await (await submit("/ps")).json()).toEqual({ accepted: true });
  expect(prompts()).toBe(2);
});
