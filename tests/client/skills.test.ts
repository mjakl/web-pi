import { skillsConflict, type SlashCommand } from "@core/composer";
import type { SkillSelection } from "@core/ports";
import { userEntry } from "@adapters/fake/index";
import { encodeSkillPrompt, recallSkillPrompts } from "@core/skill-prompt";
import { projectTranscript } from "@core/transcript";
import { UserMessage } from "@web/views/transcript/user";
import { CommandMenu, Composer, ComposerText } from "@web/views/Composer";
import { SkillsMenu } from "@web/views/Skills";
import { describe, expect, it, vi } from "vitest";
import {
  area,
  byId,
  click,
  field,
  flush,
  htmxEvent,
  keydown,
  mockFetch,
  mount,
  query,
  render,
  text,
  type,
} from "./helpers.ts";

const alpha = { id: "/repo/.agents/skills/alpha/SKILL.md", name: "alpha" };
const beta = { id: "/home/user/.agents/skills/beta/SKILL.md", name: "beta" };
const catalog: SlashCommand[] = [
  {
    source: "skill",
    name: "skill:alpha",
    description: "Review code",
    skillId: alpha.id,
  },
  {
    source: "skill",
    name: "skill:beta",
    description: "Explain tests",
    manual: true,
    skillId: beta.id,
  },
];
const menu = render(SkillsMenu({ commands: catalog }));

function page({
  sessionId = "s1",
  draft,
  skills,
  history = [],
}: {
  sessionId?: string | null;
  draft?: string;
  skills?: SkillSelection[];
  history?: { text: string; skills?: SkillSelection[] }[];
} = {}) {
  const content = history
    .map((entry) => {
      const node = document.createElement("div");
      node.dataset["userText"] = "";
      if (entry.skills)
        node.dataset["userSkills"] = JSON.stringify(entry.skills);
      node.textContent = entry.text;
      return node.outerHTML;
    })
    .join("");
  mount(
    `<main data-session-id="${sessionId ?? ""}" data-cwd="/repo"><div id="toasts"></div>${content}${render(Composer({ ...(sessionId ? { sessionId } : {}), cwd: "/repo", ...(draft === undefined ? {} : { draft }), ...(skills === undefined ? {} : { skills }) }))}</main>`,
  );
  const submits: SubmitEvent[] = [];
  byId("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    submits.push(event);
  });
  return { submits };
}
async function setup() {
  const { setUpComposer } = await import("@web/client/composer");
  setUpComposer();
}
async function open() {
  byId("skills-menu").showPopover();
  await flush();
}
function selected(): SkillSelection[] {
  return JSON.parse(field("#composer-skills").value) as SkillSelection[];
}
function option(id: string): HTMLElement {
  const row = [
    ...document.querySelectorAll<HTMLElement>(
      "#skills-results [data-skill-id]",
    ),
  ].find((entry) => entry.dataset["skillId"] === id);
  if (!row) throw new Error(`Missing skill ${id}`);
  return row;
}
describe("skill selection", () => {
  it("lists manual skills first and sorts each group by name", () => {
    mount(
      render(
        SkillsMenu({
          commands: [
            {
              source: "skill",
              name: "skill:gamma",
              description: "Auto gamma",
              skillId: "/skills/gamma/SKILL.md",
              manual: false,
            },
            {
              source: "skill",
              name: "skill:zeta",
              description: "Manual zeta",
              skillId: "/skills/zeta/SKILL.md",
              manual: true,
            },
            {
              source: "skill",
              name: "skill:alpha",
              description: "Auto alpha",
              skillId: alpha.id,
            },
            {
              source: "skill",
              name: "skill:beta",
              description: "Manual beta",
              skillId: beta.id,
              manual: true,
            },
            {
              source: "extension",
              name: "excluded-extension",
              description: "Not a skill",
            },
            {
              source: "skill",
              name: "skill:missing-id",
              description: "No skill identity",
            },
          ],
        }),
      ),
    );
    expect(
      [...document.querySelectorAll("[data-skill-id]")].map((row) =>
        row.getAttribute("data-skill-name"),
      ),
    ).toEqual(["beta", "zeta", "alpha", "gamma"]);
  });

  it.each(["s1", null])(
    "searches and multi-selects discovered and manual skills in %s composer",
    async (sessionId) => {
      const fetch = mockFetch(() => text(menu));
      const { submits } = page({ sessionId });
      await setup();
      await open();
      expect(String(fetch.mock.calls[0]?.[0])).toBe(
        sessionId ? "/sessions/s1/skills" : "/workspaces/skills?cwd=%2Frepo",
      );
      expect(document.activeElement).toBe(field("#skills-filter"));
      expect(option(alpha.id).textContent).toBe("alpha");
      expect(option(beta.id).textContent).toBe("betaManual");
      type(field("#skills-filter"), "explain");
      expect(option(alpha.id).hidden).toBe(true);
      expect(option(beta.id).hidden).toBe(false);
      keydown(field("#skills-filter"), "ArrowDown");
      expect(document.activeElement).toBe(option(beta.id));
      click(option(beta.id));
      type(field("#skills-filter"), "");
      click(option(alpha.id));
      expect(selected()).toEqual([beta, alpha]);
      expect(byId("skills-label").textContent).toBe("Skills (2)");
      expect(byId("skills-trigger").getAttribute("aria-label")).toBe(
        "Skills (2)",
      );
      expect(option(beta.id).getAttribute("aria-selected")).toBe("true");
      keydown(option(alpha.id), "ArrowUp");
      expect(document.activeElement).toBe(option(beta.id));
      keydown(option(beta.id), "ArrowDown");
      expect(document.activeElement).toBe(option(alpha.id));
      keydown(option(alpha.id), "ArrowUp");
      keydown(option(beta.id), "ArrowUp");
      expect(document.activeElement).toBe(field("#skills-filter"));
      keydown(field("#skills-filter"), "Escape");
      expect(document.activeElement).toBe(byId("skills-trigger"));
      expect(byId("skills-trigger").getAttribute("aria-expanded")).toBe(
        "false",
      );
      expect(selected()).toEqual([beta, alpha]);
      expect(
        byId("composer").querySelector(".composer-image-preview"),
      ).toBeNull();
      expect(area().value).toBe("");
      expect(
        (query(".composer-action-primary") as HTMLButtonElement).disabled,
      ).toBe(false);
      keydown(area(), "Enter");
      expect(submits).toHaveLength(1);
    },
  );

  it.each([
    {},
    { isComposing: true },
    { keyCode: 229 },
    { ctrlKey: true },
    { shiftKey: true },
  ])(
    "cancels implicit search submission without changing the draft or selection (%j)",
    async (modifiers) => {
      mockFetch(() => text(menu));
      const { submits } = page({
        draft: "unfinished request",
        skills: [alpha],
      });
      await setup();
      await open();
      type(field("#skills-filter"), "beta");
      const event = keydown(field("#skills-filter"), "Enter", modifiers);
      expect(event.defaultPrevented).toBe(true);
      expect(submits).toHaveLength(0);
      expect(area().value).toBe("unfinished request");
      expect(selected()).toEqual([alpha]);
      expect(field("#skills-filter").value).toBe("beta");
      expect(document.activeElement).toBe(field("#skills-filter"));
    },
  );

  it("keeps the dropdown usable for steer and follow-up during a running turn", async () => {
    mockFetch(() => text(menu));
    page();
    await setup();
    byId("status").innerHTML =
      '<span id="session-state" data-running="true"></span>';
    htmxEvent(byId("status"), "htmx:after:settle");
    await open();
    expect((byId("skills-trigger") as HTMLButtonElement).disabled).toBe(false);
    click(option(beta.id));
    expect(query(".composer-action-primary").getAttribute("data-action")).toBe(
      "steer",
    );
    keydown(document.body, "Alt", { altKey: true });
    expect(query(".composer-action-primary").getAttribute("data-action")).toBe(
      "followup",
    );
  });

  it("allows a leading skill command with independent selections, but rejects other commands", async () => {
    mockFetch(() => text(menu));
    const { submits } = page();
    await setup();
    await open();
    click(option(alpha.id));
    type(area(), "/skill:alpha explain this");
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
    expect(area().value).toBe("");
    expect(selected()).toEqual([]);
    expect(byId("skills-label").textContent).toBe("Skills");
    click(option(alpha.id));
    const isPost = ([, options]: [unknown, RequestInit?]) =>
      options?.method === "POST";
    const sends = vi.mocked(fetch).mock.calls.filter(isPost).length;
    for (const command of ["/session", "/name reply", "!ls"]) {
      byId("toasts").replaceChildren();
      type(area(), command);
      expect(keydown(area(), "Enter").defaultPrevented).toBe(true);
      expect(vi.mocked(fetch).mock.calls.filter(isPost)).toHaveLength(sends);
      expect(area().value).toBe(command);
      expect(selected()).toEqual([alpha]);
      // The same words the server answers with.
      expect(byId("toasts").textContent).toBe(skillsConflict(command));
    }
  });

  it("keeps skill-only slash results empty even if provided to the view", () => {
    const commands = [
      { name: "skill:alpha", description: "Alpha", source: "skill" as const },
    ];
    mount(render(CommandMenu({ commands })));
    expect(query(".composer-command-empty").textContent).toBe(
      "No commands available",
    );
    expect(query(".composer-menu-header").textContent).toContain("0 commands");
    expect(document.querySelector("[data-index]")).toBeNull();
    expect(
      document.querySelector(".composer-menu-header .composer-menu-hint"),
    ).toBeNull();
  });

  it("restores selections across reload, empty server override, and new-session promotion", async () => {
    mockFetch(() => text(menu));
    page({ sessionId: null });
    await setup();
    await open();
    click(option(alpha.id));
    vi.advanceTimersByTime(300);
    expect(
      JSON.parse(localStorage.getItem("web-pi:draft-skills:new:/repo") ?? "[]"),
    ).toEqual([alpha]);
    const { openDraft, promoteDraft } = await import("@web/client/drafts");
    promoteDraft(openDraft("new:/repo"), "s7");
    expect(localStorage.getItem("web-pi:draft-skills:new:/repo")).toBeNull();
    expect(
      JSON.parse(localStorage.getItem("web-pi:draft-skills:s7") ?? "[]"),
    ).toEqual([alpha]);
    // A navigation remount reads the promoted draft, without relying on the menu request.
    htmxEvent(byId("composer"), "htmx:before:cleanup");
    byId("composer").outerHTML = render(
      Composer({ sessionId: "s7", cwd: "/repo" }),
    );
    htmxEvent(byId("composer"), "htmx:after:process");
    expect(selected()).toEqual([alpha]);
    htmxEvent(byId("composer"), "htmx:before:cleanup");
    byId("composer").outerHTML = render(
      Composer({ sessionId: "s7", cwd: "/repo", skills: [] }),
    );
    htmxEvent(byId("composer"), "htmx:after:process");
    expect(selected()).toEqual([]);
    expect(localStorage.getItem("web-pi:draft-skills:s7")).toBeNull();
  });

  it("keeps unverified prior selections removable after a failed fetch, and honors old plain-text drafts", async () => {
    localStorage.setItem("web-pi:draft:s1", "unfinished");
    localStorage.setItem("web-pi:draft-skills:s1", JSON.stringify([alpha]));
    mockFetch(() => text("error", 500));
    page();
    await setup();
    await open();
    expect(area().value).toBe("unfinished");
    expect(option(alpha.id).textContent).toContain(
      "Selected · select to remove",
    );
    expect(
      query(".composer-skill-chip").classList.contains("is-unavailable"),
    ).toBe(false);
    click(option(alpha.id));
    expect(selected()).toEqual([]);
    expect(byId("skills-results").textContent).toContain(
      "Could not load skills",
    );
  });

  it("restores exact authored history without hook additions", async () => {
    mockFetch(() => text(menu));
    page();
    const original = "/skill:alpha  keep 🦉\n  ";
    const encoded = encodeSkillPrompt(original, [beta], "PRIVATE");
    const item = projectTranscript([
      userEntry("u1", null, `Prefix\n${encoded}\nSuffix`),
    ]).items[0];
    if (item?.kind !== "user") throw new Error("Missing user item");
    query("main").insertAdjacentHTML(
      "afterbegin",
      render(UserMessage({ item })),
    );
    await setup();
    keydown(area(), "ArrowUp");
    expect(area().value).toBe(original);
    expect(selected()).toEqual([beta]);
  });

  it("announces the queue recall warning through the existing visible status shelf", async () => {
    page();
    const { setUpToasts } = await import("@web/client/toasts");
    setUpToasts();
    const recalled = recallSkillPrompts(
      [
        { text: "prose first", behavior: "steer" },
        {
          text: encodeSkillPrompt("/skill:alpha later", [beta], "PRIVATE"),
          behavior: "followUp",
        },
      ],
      [alpha, beta],
    );
    document.body.dispatchEvent(
      new CustomEvent("web-pi:toast", {
        detail: { level: "warning", message: recalled.warning },
      }),
    );
    const notice = query(".notice-shelf-item.is-warning");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("Select alpha in Skills");
    expect(notice.hidden).toBe(false);
    expect(query(".notice-shelf-text").tabIndex).toBe(0);
  });

  it("restores text and skill payload through history, recall, and a replaced textarea", async () => {
    page({
      history: [
        { text: "same", skills: [alpha] },
        { text: "same", skills: [beta] },
        { text: "old" },
      ],
    });
    await setup();
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("old");
    expect(selected()).toEqual([]);
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("same");
    expect(selected()).toEqual([beta]);
    keydown(area(), "ArrowUp");
    expect(area().value).toBe("same");
    expect(selected()).toEqual([alpha]);
    const previous = area();
    previous.outerHTML = render(ComposerText({ draft: "rewind", skills: [] }));
    htmxEvent(query(".composer-surface"), "htmx:after:settle");
    expect(selected()).toEqual([]);
    area().outerHTML = render(
      ComposerText({ draft: "recalled text", skills: [beta] }),
    );
    htmxEvent(query(".composer-surface"), "htmx:after:settle");
    expect(selected()).toEqual([beta]);
  });
});

describe("skill chips and inline completion", () => {
  const removed = { id: "old", name: "<old>" };
  const remove = (name: string) => query(`[aria-label="Remove ${name}"]`);
  const hint = () => query("#skill-menu .composer-menu-hint").textContent;
  it("shares a pending catalog with restored chips, the popover and the latest $ query", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = mockFetch(() => text(menu));
    fetch.mockImplementation(() => pending.promise);
    page({ skills: [alpha, removed, beta] });
    await setup();
    expect(fetch).toHaveBeenCalledOnce();
    expect(remove("skill <old>")).toBeTruthy();
    expect(document.querySelector(".is-unavailable")).toBeNull();
    await open();
    expect(query(".composer-skills-hint").textContent).toBe(
      "Type $ in your message to add a skill",
    );
    type(area(), "$a");
    type(area(), "$be");
    pending.resolve(text(menu));
    await flush();
    expect(fetch).toHaveBeenCalledOnce();
    expect(query("#skill-menu .composer-command-name").textContent).toBe(
      "$betaManual",
    );
    expect(query("#skill-menu .composer-command-description").textContent).toBe(
      "Explain tests",
    );
    expect(query("#skill-menu .is-selected .sr-only").textContent).toBe(
      ", added",
    );
    expect(
      query("#skill-chips .is-unavailable .composer-skill-chip-icon svg"),
    ).toBeTruthy();
    expect(byId("skills-trigger").classList.contains("has-unavailable")).toBe(
      true,
    );
    expect(byId("skills-trigger").getAttribute("aria-label")).toContain(
      "unavailable",
    );
    expect(selected()).toEqual([alpha, removed, beta]);
    expect(
      [...byId("skill-chips").children].map((chip) =>
        chip.getAttribute("title"),
      ),
    ).toEqual([removed.name, alpha.name, beta.name]);
    type(area(), "");
    click(remove("unavailable skill <old>"));
    expect(document.activeElement).toBe(remove("skill alpha"));
    expect(selected()).toEqual([alpha, beta]);
    expect(byId("skills-trigger").getAttribute("aria-label")).toBe(
      "Skills (2)",
    );
    expect(byId("skills-trigger").classList.contains("has-unavailable")).toBe(
      false,
    );
    click(remove("skill beta"));
    expect(document.activeElement).toBe(remove("skill alpha"));
    expect(option(beta.id).getAttribute("aria-selected")).toBe("false");
    click(remove("skill alpha"));
    expect(document.activeElement).toBe(area());
    expect(byId("skill-chips").hidden).toBe(true);
    expect(byId("skill-chips").children).toHaveLength(0);
    expect(
      (query(".composer-action-primary") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it.each([
    "$HOME",
    "$PATH",
    "$USER",
    "$50",
    "${VAR}",
    "$(cmd)",
    "$$",
    " /skill:alpha $a",
    "!ls $a",
  ])("closes synchronously and releases arrows on %s", async (value) => {
    mockFetch(() => text(menu));
    page();
    await setup();
    type(area(), "$a");
    await flush();
    expect(byId("skill-menu").hidden).toBe(false);
    type(area(), value);
    expect(byId("skill-menu").hidden).toBe(true);
    expect(keydown(area(), "ArrowDown").defaultPrevented).toBe(false);
  });

  it.each(["$", "$unpicked"])(
    "sends %j as literal text without a pick",
    async (value) => {
      const fetch = mockFetch(() => text(menu));
      page();
      await setup();
      type(area(), value);
      await flush();
      keydown(area(), "Enter");
      const body = fetch.mock.calls.find(
        ([, init]) => init?.method === "POST",
      )?.[1]?.body;
      expect(body).toBeInstanceOf(FormData);
      if (!(body instanceof FormData)) throw new Error("Missing submission");
      expect(body.get("text")).toBe(value);
      expect(body.get("skills")).toBe("[]");
    },
  );

  it.each(["Tab", "ArrowDown + Enter"])(
    "picks a bare $ with %s and never toggles off a repeated pick",
    async (key) => {
      mockFetch(() => text(menu));
      const { submits } = page();
      await setup();
      type(area(), "use $");
      await flush();
      expect(query("#skill-menu .composer-menu-header").textContent).toContain(
        "Skills · 2 skills",
      );
      expect(hint()).toBe("Tab");
      const pick = key === "Tab" ? beta : alpha;
      if (key !== "Tab") {
        keydown(area(), "ArrowDown");
        expect(hint()).toBe("Tab / Enter");
      }
      keydown(area(), key === "Tab" ? "Tab" : "Enter");
      expect(area().value).toBe("use ");
      expect(area().selectionStart).toBe(4);
      expect(selected()).toEqual([pick]);
      expect(byId("skill-menu").hidden).toBe(true);
      type(area(), `$${pick.name}`);
      expect(query("#skill-menu .composer-menu-header").textContent).toContain(
        "1 match",
      );
      expect(query("#skill-menu .is-selected")).toBeTruthy();
      keydown(area(), "Enter");
      expect(selected()).toEqual([pick]);
      expect(area().value).toBe("");
      expect(submits).toHaveLength(0);
    },
  );

  it.each([
    ["Fix $alpha later", 7, "Fix later", 4],
    ["$alpha\nnext", 2, "\nnext", 0],
  ] as const)(
    "strips the whole token under the caret on a mouse pick in %j",
    async (value, caret, after, position) => {
      mockFetch(() => text(menu));
      page();
      await setup();
      area().value = value;
      area().setSelectionRange(caret, caret);
      area().dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
      query('#skill-menu [data-skill-name="alpha"]').dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      expect(area().value).toBe(after);
      expect(area().selectionStart).toBe(position);
      expect(selected()).toEqual([alpha]);
    },
  );

  it("leaves even a matching token literal when the menu is dismissed", async () => {
    const fetch = mockFetch(() => text(menu));
    page();
    await setup();
    type(area(), "$alpha");
    await flush();
    keydown(area(), "Escape");
    keydown(area(), "Enter");
    const body = fetch.mock.calls.find(
      ([, init]) => init?.method === "POST",
    )?.[1]?.body;
    if (!(body instanceof FormData)) throw new Error("Missing submission");
    expect(body.get("text")).toBe("$alpha");
    expect(body.get("skills")).toBe("[]");
  });

  it.each([false, true])(
    "keeps the navigated bare-$ pick across a refresh (changed: %s)",
    async (changed) => {
      const fetch = mockFetch(() => text(menu));
      const { submits } = page();
      await setup();
      type(area(), "$");
      await flush();
      type(area(), "");
      vi.advanceTimersByTime(10_001);
      const pending = Promise.withResolvers<Response>();
      fetch.mockImplementation(() => pending.promise);
      type(area(), "$");
      keydown(area(), "ArrowDown");
      const active = () => query('#skill-menu [data-active="true"]');
      const before = active();
      expect(before.dataset["skillId"]).toBe(alpha.id);
      // Another manual skill moves alpha down one row in the refreshed list.
      const commands = [...catalog];
      if (changed)
        commands.push({
          source: "skill",
          name: "skill:gamma",
          description: "Gamma",
          skillId: "gamma",
          manual: true,
        });
      pending.resolve(text(render(SkillsMenu({ commands }))));
      await flush();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(active().dataset["skillId"]).toBe(alpha.id);
      if (changed) expect(active().dataset["index"]).toBe("2");
      else expect(active()).toBe(before);
      expect(hint()).toBe("Tab / Enter");
      keydown(area(), "Enter");
      expect(selected()).toEqual([alpha]);
      expect(submits).toHaveLength(0);
    },
  );

  it("sends bare $ literally when a refresh removes the navigated skill", async () => {
    const fetch = mockFetch(() => text(menu));
    page();
    await setup();
    type(area(), "$");
    await flush();
    type(area(), "");
    vi.advanceTimersByTime(10_001);
    fetch.mockResolvedValueOnce(
      text(
        render(
          SkillsMenu({
            commands: catalog.filter((command) => command.skillId !== alpha.id),
          }),
        ),
      ),
    );
    type(area(), "$");
    keydown(area(), "ArrowDown");
    expect(hint()).toBe("Tab / Enter");
    await flush();
    expect(query('#skill-menu [data-active="true"]').dataset["skillId"]).toBe(
      beta.id,
    );
    expect(hint()).toBe("Tab");
    keydown(area(), "Enter");
    const body = fetch.mock.calls.find(
      ([, init]) => init?.method === "POST",
    )?.[1]?.body;
    if (!(body instanceof FormData)) throw new Error("Missing submission");
    expect(body.get("text")).toBe("$");
    expect(body.get("skills")).toBe("[]");
  });

  it("marks only chip strip edges with more content beyond them", async () => {
    mockFetch(() => text(menu));
    page({ skills: [alpha] });
    const chips = byId("skill-chips");
    Object.defineProperties(chips, {
      scrollWidth: { value: 300 },
      clientWidth: { value: 100 },
    });
    await setup();
    expect(chips.classList.contains("has-overflow-right")).toBe(true);
    expect(chips.classList.contains("has-overflow-left")).toBe(false);
    chips.scrollLeft = 100;
    chips.dispatchEvent(new Event("scroll"));
    expect(chips.classList.contains("has-overflow-right")).toBe(true);
    expect(chips.classList.contains("has-overflow-left")).toBe(true);
    chips.scrollLeft = 199;
    chips.dispatchEvent(new Event("scroll"));
    expect(chips.classList.contains("has-overflow-right")).toBe(false);
    expect(chips.classList.contains("has-overflow-left")).toBe(true);
  });

  it("keeps the previous catalog immediately usable during a refresh and reconciles missing skills", async () => {
    const fetch = mockFetch(() => text(menu));
    page({ skills: [alpha] });
    await setup();
    await flush();
    vi.advanceTimersByTime(10_001);
    const pending = Promise.withResolvers<Response>();
    fetch.mockImplementation(() => pending.promise);
    await open();
    type(area(), "$alph");
    expect(query("#skill-menu .composer-command-name").textContent).toBe(
      "$alpha",
    );
    pending.resolve(text(render(SkillsMenu({ commands: [] }))));
    await flush();
    expect(byId("skill-menu").hidden).toBe(true);
    expect(remove("unavailable skill alpha")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ignores a late catalog after the composer unmounts", async () => {
    const fetch = mockFetch(() => text(menu));
    const pending = Promise.withResolvers<Response>();
    fetch.mockImplementation(() => pending.promise);
    page({ skills: [removed] });
    await setup();
    type(area(), "$a");
    const form = byId("composer");
    htmxEvent(form, "htmx:before:cleanup");
    form.remove();
    pending.resolve(text(menu));
    await flush();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(form.querySelector("#skill-menu[hidden]")).not.toBeNull();
    expect(form.querySelector(".is-unavailable")).toBeNull();
  });

  it("does not trap send on an empty catalog", async () => {
    mockFetch(() => text(render(SkillsMenu({ commands: [] }))));
    const { submits } = page();
    await setup();
    type(area(), "$");
    await flush();
    expect(byId("skill-menu").textContent).toContain("No skills found");
    expect(byId("skill-menu").querySelector(".composer-menu-hint")).toBeNull();
    keydown(area(), "ArrowDown");
    keydown(area(), "Enter");
    expect(submits).toHaveLength(1);
  });
});
