import { assistantEntry, createFakeWorld, userEntry } from "@adapters/fake";
import { encodeSkillPrompt } from "@core/skill-prompt";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { createHarness, MODEL_ID, PROVIDER } from "#/adapters/pi-harness";
import { storedSession, testApp } from "#/web/fixtures/test-app";
import { parseHtml, requestFinished, required } from "#/web/helpers";
import { htmxBrowser, type Transport } from "#/web/htmx4-browser";
import type {
  Document,
  HTMLButtonElement,
  HTMLInputElement,
  HTMLTextAreaElement,
  HTMLElement,
} from "happy-dom";
import { expect, it, onTestFinished, vi } from "vitest";

const skill = { id: "/fake/skills/testing/SKILL.md", name: "testing" };
function branched() {
  const session = storedSession();
  session.entries.push(
    userEntry("u2", "u1", "Try <another> way"),
    assistantEntry("a2", "u2", "A different answer", 200),
    userEntry(
      "u3",
      "u1",
      encodeSkillPrompt("Unanswered", [skill], "private expansion"),
    ),
  );
  session.leafId = "a1";
  return session;
}
const url = "/sessions/s1";
const branches = `${url}/branches`;
const navigate = `${url}/navigate`;

it("reads all tips on opening without activating or rendering the session", async () => {
  const { app, world, workspace } = testApp({ sessions: [branched()] });
  const page = parseHtml(await (await app.request(url)).text());
  const trigger = required(
    page.querySelector(
      '.shell-top-bar-row > [aria-label="Switch conversation branch"]',
    ),
  );
  expect(trigger.matches(".shell-top-bar-tab.shell-branches-trigger")).toBe(
    true,
  );
  expect(trigger.getAttribute("popovertarget")).toBe("branches-panel");
  expect(trigger.textContent).toBe("Branches");
  expect(
    trigger.querySelector(
      '.shell-panel-icon > svg[width="12"][height="12"][aria-hidden="true"]',
    ),
  ).not.toBeNull();
  expect(
    trigger.querySelector(':scope > svg[aria-hidden="true"]'),
  ).not.toBeNull();
  expect(trigger.closest("#top-bar-tabs")).toBeNull();
  expect(page.querySelector("#branches-panel")?.getAttribute("popover")).toBe(
    "auto",
  );
  expect(page.querySelector("#branch-list")?.childElementCount).toBe(0);
  const view = vi.spyOn(workspace, "viewSession");
  const response = await app.request(branches);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const html = await response.text();
  expect(html).toContain("Try &lt;another&gt; way");
  expect(html).not.toContain("private expansion");
  const list = parseHtml(html);
  const rows = [...list.querySelectorAll(".shell-branch-row")];
  expect(rows[0]?.tagName).toBe("DIV");
  expect(rows[0]?.textContent).toContain("Current");
  expect(
    rows.slice(1).map(
      (row) =>
        (
          JSON.parse(required(row.getAttribute("hx-vals"))) as {
            entryId: string;
          }
        ).entryId,
    ),
  ).toEqual(["u3", "a2"]);
  expect(world.runtime.get("s1")).toBeUndefined();
  expect(view).not.toHaveBeenCalled();
});

it("refuses duplicate IDs instead of expanding a saved chain into repeated branches", async () => {
  const session = storedSession();
  let parent: string | null = null;
  for (let i = 0; i < 9; i++) {
    const id = `duplicate-${String(i)}`;
    const entry = userEntry(id, parent, "Repeated");
    session.entries.push(entry, { ...entry });
    parent = id;
  }
  const { app, world } = testApp({ sessions: [session] });
  const result = await app.request(branches);
  expect(result.headers.get("HX-Reswap")).toBe("none");
  expect(result.headers.get("HX-Trigger")).toContain("duplicate entry IDs");
  expect(world.runtime.get("s1")).toBeUndefined();
});

it("keeps the switcher out of historical, missing-folder and inspection-only views", async () => {
  for (const [mode, query] of [
    ["historical", "?leaf=a2"],
    ["missing", ""],
    ["inspection", ""],
  ] as const) {
    const session = branched();
    if (mode === "inspection") session.summary.inspectionOnly = true;
    const { app, world } = testApp({
      sessions: [session],
      missingFolders: mode === "missing" ? [session.summary.cwd] : [],
    });
    expect(await (await app.request(url + query)).text()).not.toContain(
      "Switch conversation branch",
    );
    if (mode !== "historical") {
      expect((await app.request(branches)).headers.get("HX-Reswap")).toBe(
        "none",
      );
      expect(world.runtime.get("s1")).toBeUndefined();
    }
  }
});

it("refuses busy and outdated choices without moving or interrupting the runtime", async () => {
  const { app, world } = testApp({ sessions: [branched()] });
  const live = await world.runtime.open({ sessionId: "s1" });
  const move = vi.spyOn(live, "navigateTree");
  const snapshot = live.snapshot();
  vi.spyOn(live, "snapshot").mockReturnValue(snapshot);
  for (const state of ["running", "bashRunning", "compacting"] as const) {
    snapshot.status[state] = true;
    const list = parseHtml(await (await app.request(branches)).text());
    expect(list.querySelectorAll("button:disabled")).toHaveLength(2);
    expect(list.querySelector("[role=status]")?.hasAttribute("hidden")).toBe(
      false,
    );
    const result = await app.request(navigate, {
      method: "POST",
      body: new URLSearchParams({ entryId: "a2", branchTip: "true" }),
    });
    expect(result.headers.get("HX-Reswap")).toBe("none");
    expect(result.headers.get("HX-Trigger")).toContain(
      "Wait for the current operation",
    );
    snapshot.status[state] = false;
  }
  const result = await app.request(navigate, {
    method: "POST",
    body: new URLSearchParams({ entryId: "u2", branchTip: "true" }),
  });
  expect(result.headers.get("HX-Trigger")).toContain("Reopen Branches");
  expect(move).not.toHaveBeenCalled();
});

async function browser(wrap: (transport: Transport) => Transport = (t) => t) {
  const { app, world, workspace } = testApp({
    sessions: [branched(), storedSession({ id: "s2" })],
  });
  const b = await htmxBrowser(
    await (await app.request(url)).text(),
    wrap((req) => app.request(req)),
    {
      afterMarkup: (win) => {
        win.localStorage.setItem(
          "web-pi:draft-skills:s1",
          JSON.stringify([skill]),
        );
      },
    },
  );
  return { ...b, world, workspace };
}
async function open(document: Document, title: string) {
  const loaded = requestFinished(document, branches);
  const panel = required(
    document.querySelector<HTMLElement>("#branches-panel"),
  );
  Object.assign(panel, { hidePopover: vi.fn() });
  const win = required(document.defaultView);
  panel.dispatchEvent(
    Object.assign(new win.Event("toggle"), { newState: "open" }),
  );
  await loaded;
  return required(
    [
      ...document.querySelectorAll<HTMLButtonElement>("#branch-list button"),
    ].find((row) => row.textContent.includes(title)),
  );
}

it.each([true, false])(
  "keeps the list's busy=%s until the next session status swap",
  async (busy) => {
    const { document, window, workspace } = await browser();
    const swap = async (text: string) => {
      await window.eval(`htmx.swap({
        sourceElement: document.body, target: document.body, swap: 'none',
        text: ${JSON.stringify(text)}
      })`);
    };
    const opposite = `<hx-partial hx-target="#status"><span id="session-state" ${busy ? "" : "data-running"}></span></hx-partial>`;
    await swap(opposite);
    const list = await workspace.branches("s1");
    vi.spyOn(workspace, "branches").mockResolvedValue({ ...list, busy });
    const row = await open(document, "Try <another>");
    const notice = required(
      document.querySelector<HTMLElement>("#branch-list [role=status]"),
    );
    const check = (expected: boolean) => {
      expect(row.disabled).toBe(expected);
      expect(notice.hidden).toBe(!expected);
    };
    check(busy);
    await swap('<hx-partial hx-target="#turn">Unrelated update</hx-partial>');
    check(busy);
    await swap(opposite);
    check(!busy);
  },
);

it("hands a saved picker switch to SSE while session_before_tree awaits confirmation", async () => {
  const h = await createHarness({
    extensions: [
      (pi) => {
        pi.on("session_before_tree", async (_event, ctx) => {
          const confirmed = await ctx.ui.confirm(
            "Switch now?",
            "Change branch",
          );
          return { cancel: !confirmed };
        });
      },
    ],
  });
  onTestFinished(() => h.dispose());
  const manager = SessionManager.create(
    h.cwd,
    join(h.agentDir, "sessions", "saved"),
    { id: "s1" },
  );
  const root = manager.appendMessage({
    role: "user",
    content: "Question",
    timestamp: 1,
  });
  const answer = assistantEntry("ignored", null, "First answer", 100);
  if (answer.type !== "message" || answer.message.role !== "assistant")
    throw new Error("Missing fixture answer");
  const first = { ...answer.message, provider: PROVIDER, model: MODEL_ID };
  const target = manager.appendMessage(first);
  manager.branch(root);
  const current = manager.appendMessage({
    ...first,
    content: [{ type: "text", text: "Second answer" }],
  });
  const app = createWebApp({
    workspace: createWorkspace({
      ...createFakeWorld(),
      runtime: h.runtime,
      sessions: h.catalog,
    }),
    defaultCwd: h.cwd,
    staticRoot: h.root,
    renderIntervalMs: 1,
  });
  const { document, window, requests } = await htmxBrowser(
    await (await app.request(url)).text(),
    (req) => app.request(req),
  );
  const row = await open(document, "First answer");
  expect(h.runtime.get("s1")).toBeUndefined();
  const switched = requestFinished(document, navigate);
  row.click();
  const snapshot = () => h.runtime.get("s1")?.snapshot();
  await expect.poll(() => snapshot()?.status.dialog?.title).toBe("Switch now?");
  // Wake the normal saved-session poll without waiting for its two-second tick.
  document.dispatchEvent(new window.Event("visibilitychange"));
  const confirm = () =>
    document.querySelector<HTMLButtonElement>(
      '#extension-dialog button[name="confirmed"]',
    );
  await expect.poll(confirm).not.toBeNull();
  expect(requests.some((req) => req.url.includes("/events?saved=1"))).toBe(
    true,
  );
  expect(snapshot()?.branch.map((entry) => entry.id)).toContain(current);
  required(confirm()).click();
  await switched;
  expect(snapshot()?.branch.at(-1)?.id).toBe(target);
  expect(document.querySelector(`#entry-${target}`)).not.toBeNull();
  expect(h.calls).toHaveLength(0);
});

it("switches back and forth through HTMX, retaining the session draft and shell", async () => {
  const { document, window, world } = await browser();
  const sidebar = document.querySelector("#session-sidebar");
  window.eval(`{
    const input=document.querySelector('#composer-text');input.value='Unsent';input.dispatchEvent(new Event('input',{bubbles:true}));
    const files=new DataTransfer();files.items.add(new File(['bytes'],'image.png',{type:'image/png'}));
    const file=document.querySelector('#image-input');file.files=files.files;file.dispatchEvent(new Event('change',{bubbles:true}));
  }`);
  for (const [label, target] of [
    ["Try <another>", "a2"],
    ["bold", "a1"],
  ] as const) {
    const row = await open(document, label);
    const switched = requestFinished(document, navigate);
    row.click();
    await switched;
    expect(world.runtime.get("s1")?.snapshot().branch.at(-1)?.id).toBe(target);
    expect(document.querySelector(`#entry-${target}`)).not.toBeNull();
    expect(document.querySelector("#session-sidebar")).toBe(sidebar);
    expect(
      document.querySelector<HTMLTextAreaElement>("#composer-text")?.value,
    ).toBe("Unsent");
    expect(
      document.querySelector<HTMLInputElement>("#image-input")?.files?.length,
    ).toBe(1);
    expect(document.querySelector("#skill-chips")?.textContent).toContain(
      "testing",
    );
  }
});
it("offers a returned prompt separately rather than overwriting unsent work", async () => {
  const { document, world } = await browser();
  const row = await open(document, "Unanswered");
  const switched = requestFinished(document, navigate);
  row.click();
  await switched;
  expect(world.runtime.get("s1")?.snapshot().branch.at(-1)?.id).toBe("u1");
  expect(
    document.querySelector<HTMLTextAreaElement>("#composer-text")?.value,
  ).toBe("");
  expect(document.querySelector("#skill-chips")?.textContent).toContain(
    "testing",
  );
  expect(document.querySelector("#composer-recovery")?.textContent).toContain(
    "Branch prompt: Unanswered",
  );
  required(
    document.querySelector<HTMLButtonElement>("#skill-chips button"),
  ).click();
  required(
    document.querySelector<HTMLButtonElement>("#composer-recovery button"),
  ).click();
  expect(
    document.querySelector<HTMLTextAreaElement>("#composer-text")?.value,
  ).toBe("Unanswered");
  expect(document.querySelector("#skill-chips")?.textContent).toContain(
    "testing",
  );
});

it("drops repeated picks and rejects a late response after leaving the conversation", async () => {
  const posted = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const { document, requests } = await browser((transport) => async (req) => {
    const result = await transport(req);
    if (new URL(req.url).pathname === navigate) {
      posted.resolve(undefined);
      await release.promise;
    }
    return result;
  });
  const first = await open(document, "Try <another>");
  const second = required(
    document.querySelector<HTMLButtonElement>("#branch-list button"),
  );
  const finished = requestFinished(document, navigate);
  first.click();
  second.click();
  try {
    await posted.promise;
    expect(
      document.querySelector(".shell-navigation-status")?.textContent,
    ).toContain("Switching branch: Try <another>");
    expect(document.querySelector(".chat-window[inert]")).not.toBeNull();
    expect(requests.filter((req) => req.url.endsWith(navigate))).toHaveLength(
      1,
    );
    expect(
      document.querySelector<HTMLButtonElement>(".shell-branches-trigger")
        ?.disabled,
    ).toBe(true);
    required(document.querySelector<HTMLElement>("#row-s2 a")).click();
    await expect
      .poll(() =>
        document.querySelector("main")?.getAttribute("data-session-id"),
      )
      .toBe("s2");
  } finally {
    release.resolve(undefined);
  }
  await finished;
  expect(document.querySelector("main")?.getAttribute("data-session-id")).toBe(
    "s2",
  );
  expect(document.querySelector("#entry-a2")).toBeNull();
});

it("keeps the transcript and explains a tip that changed while the panel was open", async () => {
  const { document, world } = await browser();
  const row = await open(document, "Try <another>");
  required(world.store.get("s1")).entries.push(
    userEntry("u4", "a2", "More work"),
  );
  const finished = requestFinished(document, navigate);
  row.click();
  await finished;
  expect(document.querySelector("#toasts")?.textContent).toContain(
    "Reopen Branches",
  );
  expect(document.querySelector(".chat-window[inert]")).toBeNull();
  expect(document.querySelector(".shell-navigation-status")?.textContent).toBe(
    "",
  );
  expect(document.querySelector("#entry-a1")).not.toBeNull();
  expect(
    document.querySelector<HTMLButtonElement>(".shell-branches-trigger")
      ?.disabled,
  ).toBe(false);
});
