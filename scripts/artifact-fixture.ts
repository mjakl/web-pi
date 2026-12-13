import {
  assistantEntry,
  createFakeWorld,
  userEntry,
  type FakeStoredSession,
  type ScriptedStep,
} from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import { serve } from "@hono/node-server";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// `html-ui` visualizations in the real Hono app, over fictional in-memory
// sessions: what runs, what must not, and a scripted streaming answer.
// Nothing loads Pi resources, credentials, user sessions, or a model. See
// docs/screenshots.md.

const port = Number(process.env["WEB_PI_PORT"] ?? 30143);
if (!Number.isInteger(port) || port < 0 || port === 30142)
  throw new Error("WEB_PI_PORT must be a development port, never 30142");

const root = mkdtempSync(join(tmpdir(), "web-pi-artifacts-"));
const cwd = join(root, "field-notes");
mkdirSync(cwd);

const fence = (language: string, body: string) =>
  `\`\`\`${language}\n${body.trim()}\n\`\`\``;

/** Self-contained and stateful: the count shows whether a frame survived. */
const COUNTER = fence(
  "html-ui",
  `
<p><button id="add" type="button">Add a release</button>
  <label>Bar width <input id="width" type="range" min="8" max="40" value="24"></label>
  <output id="count">3 releases</output></p>
<svg id="bars" height="120" role="img" aria-label="Releases per month"></svg>
<script>
  const values = [4, 7, 5];
  const bars = document.getElementById("bars");
  const width = document.getElementById("width");
  function draw() {
    const step = Number(width.value) + 6;
    bars.setAttribute("width", String(values.length * step));
    bars.innerHTML = values.map((value, index) =>
      '<rect fill="currentColor" x="' + index * step + '" y="' + (120 - value * 10) +
      '" width="' + width.value + '" height="' + value * 10 + '"></rect>').join("");
    document.getElementById("count").textContent = values.length + " releases";
  }
  document.getElementById("add").addEventListener("click", () => {
    values.push(1 + Math.floor(Math.random() * 10));
    draw();
  });
  width.addEventListener("input", draw);
  draw();
</script>`,
);

/** Uses the runtime's bundled libraries when its document provides them. */
const LIBRARIES = fence(
  "html-ui",
  `
<p id="formula"></p>
<canvas id="chart" height="160"></canvas>
<svg id="dots" width="240" height="40"></svg>
<ul id="missing"></ul>
<script>
  addEventListener("load", () => {
    const missing = (name) => {
      const item = document.createElement("li");
      item.textContent = name + " is not provided by this runtime.";
      document.getElementById("missing").append(item);
    };
    if (window.katex)
      katex.render("\\\\bar{x} = \\\\frac{1}{n}\\\\sum_{i=1}^{n} x_i", document.getElementById("formula"));
    else missing("KaTeX");
    if (window.Chart)
      new Chart(document.getElementById("chart"), {
        type: "line",
        data: {
          labels: ["June", "July", "August", "September"],
          datasets: [{ label: "Open issues", data: [31, 24, 18, 9] }],
        },
      });
    else missing("Chart.js");
    if (window.d3)
      d3.select("#dots").selectAll("circle").data([20, 70, 120, 170, 220]).join("circle")
        .attr("cx", (x) => x).attr("cy", 20).attr("r", 8).attr("fill", "currentColor");
    else missing("D3");
  });
</script>`,
);

const timestamp = "2026-09-01T14:00:00.000Z";
function session(
  id: string,
  name: string,
  turns: [question: string, answer: string][],
): FakeStoredSession {
  const entries: SessionEntry[] = [];
  for (const [index, [question, answer]] of turns.entries()) {
    const turn = `${id}-${String(index)}`;
    entries.push(
      userEntry(`${turn}-u`, entries.at(-1)?.id ?? null, question),
      assistantEntry(`${turn}-a`, `${turn}-u`, answer, 4200),
    );
  }
  return {
    summary: {
      id,
      name,
      cwd,
      createdAt: timestamp,
      modifiedAt: timestamp,
      fileSize: 1000,
    },
    entries,
  };
}

const filler = Array.from(
  { length: 12 },
  (_, index) =>
    `Release note ${String(index + 1)}: nothing in this paragraph draws anything. It only makes the conversation long enough that the first visualization is off screen when the page opens.`,
).join("\n\n");

const visualizations = session("visualizations", "Visualizations", [
  [
    "Chart the releases so far.",
    `## Releases per month\n\nThis first chart is above the fold of a long conversation: it starts only once you scroll up to it.\n\n${COUNTER}\n\nAdd a release or two, then keep reading.`,
  ],
  ["Summarize the release notes.", filler],
  [
    "Show the issue trend and the formula behind the average.",
    `Two independent visualizations follow. Each keeps its own state.\n\n${COUNTER}\n\nThe second one uses the bundled libraries:\n\n${LIBRARIES}\n\nBoth stay as they are while later answers stream in below.`,
  ],
]);

const boundaries = session("boundaries", "What does not run", [
  [
    `A request can quote one, and it stays text:\n\n${fence("html-ui", "<b>from the user</b>")}`,
    [
      "None of the following may run. Each shows as text or as an ordinary code block.",
      `An \`html\` fence:\n\n${fence("html", "<script>document.title = 'ran html'</script>")}`,
      `A quoted example:\n\n> ${fence("html-ui", "<script>document.title = 'ran quote'</script>").replaceAll("\n", "\n> ")}`,
      `An example in a list:\n\n- ${fence("html-ui", "<script>document.title = 'ran list'</script>").replaceAll("\n", "\n  ")}`,
      `A longer fence around one:\n\n\`\`\`\`markdown\n${fence("html-ui", "<b>inner</b>")}\n\`\`\`\``,
      "Indented code:\n\n    ```html-ui\n    <b>indented</b>\n    ```",
      "Raw HTML: <script>document.title = 'ran raw'</script> <img src=x onerror=\"document.title = 'ran img'\">",
      "And a fence the answer never closed keeps its source and its Copy button:\n\n```html-ui\n<p>unfinished</p>\n<script>document.title = 'ran unclosed'",
    ].join("\n\n"),
  ],
]);
const stopped = assistantEntry(
  "boundaries-stopped-a",
  "boundaries-stopped-u",
  `Stopped answers show their source:\n\n${COUNTER}`,
  4300,
);
if (stopped.type === "message" && stopped.message.role === "assistant")
  stopped.message.stopReason = "aborted";
const thinking = assistantEntry(
  "boundaries-thinking-a",
  "boundaries-thinking-u",
  "The reasoning above mentions a visualization; it is text there. Open **Thinking** to check.",
  4400,
);
if (thinking.type === "message" && thinking.message.role === "assistant")
  thinking.message.content.unshift({
    type: "thinking",
    thinking: `I could draw this:\n\n${fence("html-ui", "<script>document.title = 'ran thinking'</script>")}`,
  });
boundaries.entries.push(
  userEntry("boundaries-stopped-u", "boundaries-0-a", "Draw it, then stop."),
  stopped,
  userEntry("boundaries-thinking-u", stopped.id, "Think about a chart first."),
  thinking,
);

for (const stored of [visualizations, boundaries]) {
  for (const [index, entry] of stored.entries.entries()) {
    const time = Date.parse(timestamp) + index * 15_000;
    entry.timestamp = new Date(time).toISOString();
    if (entry.type === "message") entry.message.timestamp = time;
  }
}

/**
 * Any prompt streams prose, a visualization, and more prose, slowly enough
 * to watch the placeholder; "tool" also runs a tool between two answers.
 */
function script(prompt: string): ScriptedStep[] {
  const before = `Streaming an answer to “${prompt}”. The placeholder below stands in until the whole answer is complete.`;
  const after =
    "This sentence streams after the closing fence, and the visualization starts once it ends. The fake agent drops a stopped answer, so the saved one in “What does not run” shows that case.";
  return [
    ...(prompt.includes("tool")
      ? [
          { text: `Before the tool call:\n\n${COUNTER}` },
          { tool: "read", arguments: { path: "README.md" }, result: "ok" },
        ]
      : []),
    { text: `${before}\n\n${COUNTER}\n\n${after}` },
  ];
}

const workspace = createWorkspace(
  createFakeWorld({
    sessions: [visualizations, boundaries],
    script,
    delayMs: 60,
  }),
);
const app = createWebApp({
  workspace,
  staticRoot: resolve("static"),
  defaultCwd: cwd,
  home: root,
});
const server = serve(
  { fetch: app.fetch, hostname: "127.0.0.1", port },
  (address) => {
    const origin = `http://127.0.0.1:${String(address.port)}`;
    process.stdout.write(
      `Visualization fixture listening on ${origin}/sessions/visualizations\nNegative cases: ${origin}/sessions/boundaries\n`,
    );
  },
);
function close() {
  server.close();
  if ("closeAllConnections" in server) server.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
process.once("SIGTERM", close);
process.once("SIGINT", close);
