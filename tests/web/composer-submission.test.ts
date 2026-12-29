import { createFakeWorld, FAKE_MODEL } from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import type { LiveSession } from "@core/ports";
import { createWebApp } from "@web/app";
import type {
  HTMLButtonElement,
  HTMLInputElement,
  HTMLSelectElement,
} from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { required } from "#/web/helpers";
import { htmxBrowser, type Transport } from "#/web/htmx4-browser";

type Browser = Awaited<ReturnType<typeof htmxBrowser>>;

function fixture() {
  const world = createFakeWorld({
    sessions: [
      {
        summary: {
          id: "s1",
          cwd: "/repo",
          createdAt: "2026-09-01",
          modifiedAt: "2026-09-01",
          fileSize: 0,
        },
        entries: [],
      },
    ],
  });
  world.files.stat = (path) =>
    Promise.resolve(
      path === "/repo"
        ? { size: 0, mtimeMs: 0, isFile: false, isDirectory: true }
        : undefined,
    );
  world.files.realpath = (path) => Promise.resolve(path);
  const prompt = vi.fn<LiveSession["prompt"]>().mockResolvedValue(undefined);
  const bash = vi.fn().mockResolvedValue(undefined);
  const open = world.runtime.open.bind(world.runtime);
  const openSpy = vi
    .spyOn(world.runtime, "open")
    .mockImplementation(async (target) => {
      const live = await open(target);
      live.prompt = prompt;
      live.runBash = bash;
      return live;
    });
  const workspace = createWorkspace(world);
  const app = createWebApp({
    workspace,
    defaultCwd: "/repo",
    staticRoot: "static",
  });
  return { app, world, workspace, prompt, bash, openSpy };
}

async function openComposer(
  app: ReturnType<typeof fixture>["app"],
  fresh: boolean,
  transport: Transport = (request) => app.request(request),
  options?: Parameters<typeof htmxBrowser>[2],
) {
  const html = await (
    await app.request(fresh ? "/new" : "/sessions/s1")
  ).text();
  return htmxBrowser(html, transport, options);
}

const area = (browser: Browser) =>
  required(browser.document.querySelector("textarea"));
const sendButton = (browser: Browser) =>
  required(
    browser.document.querySelector<HTMLButtonElement>(
      ".composer-action-primary",
    ),
  );
const notices = (browser: Browser) =>
  browser.document.querySelector("#toasts")?.textContent;
const posts = (browser: Browser) =>
  browser.requests.filter((request) => request.method === "POST");

async function attach(browser: Browser) {
  const { window, document } = browser;
  const input = required(
    document.querySelector<HTMLInputElement>("#image-input"),
  );
  const files = new window.FileList();
  files.push(
    new window.File([new Uint8Array([0, 128, 255])], "image.png", {
      type: "image/png",
    }),
  );
  input.files = files;
  input.dispatchEvent(new window.Event("change"));
  await expect
    .poll(() => document.querySelectorAll("#image-previews img").length)
    .toBe(1);
  return input;
}

async function expectImage(input: HTMLInputElement) {
  expect(new Uint8Array(await required(input.files[0]).arrayBuffer())).toEqual(
    new Uint8Array([0, 128, 255]),
  );
}

function typeDraft(browser: Browser, text: string) {
  area(browser).value = text;
  area(browser).dispatchEvent(
    new browser.window.Event("input", { bubbles: true }),
  );
}

function typeAndSend(browser: Browser, text: string) {
  typeDraft(browser, text);
  sendButton(browser).click();
}

const sending = (browser: Browser) =>
  browser.document.querySelector("#composer-sending")?.textContent;
const restore = (browser: Browser) =>
  required(
    browser.document.querySelector<HTMLButtonElement>(
      "#composer-recovery button",
    ),
  );

async function finished(browser: Browser, send: () => void) {
  send();
  await expect.poll(() => sending(browser)).toBe("");
}

describe("composer acceptance through shipped HTMX and real routes", () => {
  it.each(["missing folder", "rejected prompt"])(
    "allows manual recovery after a %s rejection without retrying",
    async (kind) => {
      const { app, world, prompt } = fixture();
      if (kind === "rejected prompt")
        prompt.mockRejectedValue(
          new Error("Prompt rejected: choose an available model."),
        );
      const fresh = kind === "missing folder";
      const browser = await openComposer(app, fresh);
      if (kind === "missing folder")
        world.projects.available = () => Promise.resolve(false);
      const image = await attach(browser);
      const text = "keep this request";
      await finished(browser, () => {
        typeAndSend(browser, text);
        expect(area(browser).value).toBe("");
        expect(image.files).toHaveLength(0);
      });
      expect(notices(browser)).toMatch(/folder|Prompt rejected/);
      expect(area(browser).value).toBe("");
      restore(browser).click();
      expect(area(browser).value).toBe(text);
      // The debounced draft save is the page's last delayed work.
      await expect
        .poll(() =>
          browser.window.localStorage.getItem(
            `web-pi:draft:${fresh ? "new:/repo" : "s1"}`,
          ),
        )
        .toBe(text);
      await expectImage(image);
      expect(posts(browser)).toHaveLength(1);
    },
  );

  it("recovers an ambiguous submission and stops a waiting send without replaying either", async () => {
    const { app, prompt } = fixture();
    const release = Promise.withResolvers<undefined>();
    const browser = await openComposer(app, false, async (request) => {
      const response = await app.request(request);
      if (request.method === "POST") {
        await response.text();
        await release.promise;
        throw new Error("Connection lost after dispatch");
      }
      return response;
    });
    const image = await attach(browser);
    try {
      typeAndSend(browser, "possibly accepted");
      await expect.poll(() => prompt.mock.calls.length).toBe(1);
      typeAndSend(browser, "still waiting");
      expect(sending(browser)).toContain("1 waiting");
    } finally {
      release.resolve(undefined);
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(area(browser).value).toBe("");
    expect(
      browser.document.querySelector("#composer-recovery")?.textContent,
    ).toContain("Unconfirmed");
    expect(
      browser.document.querySelector("#composer-recovery")?.textContent,
    ).toContain("still waiting");
    expect(notices(browser)).toContain("Waiting submissions were not sent.");
    restore(browser).click();
    expect(area(browser).value).toBe("possibly accepted");
    await expectImage(image);
    expect(notices(browser)).toContain(
      "Check the conversation before sending again",
    );
    // The debounced draft save is the page's last delayed work.
    await expect
      .poll(() => browser.window.localStorage.getItem("web-pi:draft:s1"))
      .toBe("possibly accepted");
    expect(posts(browser)).toHaveLength(1);
  });

  it("captures a second submit in order while a prompt preflight waits", async () => {
    const { app, prompt } = fixture();
    const pending = Promise.withResolvers<undefined>();
    prompt.mockReturnValueOnce(pending.promise);
    const browser = await openComposer(app, false);
    try {
      typeAndSend(browser, "first");
      expect(area(browser).value).toBe("");
      await expect.poll(() => prompt.mock.calls.length).toBe(1);
      sendButton(browser).click(); // Empty is not a second send.
      typeDraft(browser, "second");
      area(browser).dispatchEvent(
        new browser.window.KeyboardEvent("keydown", {
          key: "Enter",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(area(browser).value).toBe("");
      expect(sending(browser)).toContain("1 waiting");
      expect(posts(browser)).toHaveLength(1);
      typeDraft(browser, "third, not submitted");
    } finally {
      pending.resolve(undefined);
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(
      prompt.mock.calls.map(([text, input]) => [text, input?.behavior]),
    ).toEqual([
      ["first", "steer"],
      ["second", "followUp"],
    ]);
    expect(area(browser).value).toBe("third, not submitted");
  });

  it.each([false, true])(
    "never sends a retained new editor into a hidden session after failed promotion (superseded: %s)",
    async (supersede) => {
      const { app } = fixture();
      const loading = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const browser = await openComposer(app, true, async (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/sessions/new-1") {
          loading.resolve(undefined);
          await release.promise;
          return new Response("failed", { status: 404 });
        }
        if (path === "/sessions/s1")
          return new Response("failed", { status: 404 });
        return app.request(request);
      });
      typeAndSend(browser, "first");
      await loading.promise;
      typeDraft(browser, "do not send to the first session");
      try {
        if (supersede)
          browser.window.eval(`document.querySelector('#row-s1 a').click()`);
      } finally {
        release.resolve(undefined);
      }
      await expect.poll(() => notices(browser)).toContain("Could not open");
      expect(area(browser).value).toBe("do not send to the first session");
      sendButton(browser).click();
      await expect
        .poll(() => posts(browser).map((r) => new URL(r.url).pathname))
        .toEqual(["/sessions", "/sessions"]);
    },
  );

  it("keeps the first-send lane editable while its new session page loads", async () => {
    const { app, prompt } = fixture();
    const loading = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const browser = await openComposer(app, true, async (request) => {
      if (new URL(request.url).pathname === "/sessions/new-1") {
        loading.resolve(undefined);
        await release.promise;
      }
      return app.request(request);
    });
    const input = area(browser);
    try {
      typeAndSend(browser, "first");
      await loading.promise;
      expect(input.closest("[inert]")).toBeNull();
      typeAndSend(browser, "second");
      typeDraft(browser, "third");
      await expect
        .poll(() => prompt.mock.calls.map(([text]) => text))
        .toEqual(["first", "second"]);
    } finally {
      release.resolve(undefined);
    }
    await expect
      .poll(() =>
        browser.document
          .querySelector("#composer")
          ?.getAttribute("data-session-id"),
      )
      .toBe("new-1");
    expect(area(browser)).toBe(input);
    expect(input.value).toBe("third");
  });

  it("can send into the same first session before its first prompt completes", async () => {
    const { app, prompt } = fixture();
    const create = Promise.withResolvers<undefined>();
    const preflight = Promise.withResolvers<undefined>();
    prompt.mockReturnValueOnce(preflight.promise);
    const browser = await openComposer(app, true, async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/sessions"
      )
        await create.promise;
      return app.request(request);
    });
    const input = area(browser);
    try {
      typeAndSend(browser, "first");
      expect(input.value).toBe("");
      typeAndSend(browser, "second");
      expect(input.value).toBe("");
      expect(sending(browser)).toContain("1 waiting");
      typeDraft(browser, "third draft");
      input.setSelectionRange(3, 5);
      create.resolve(undefined);
      // A command waiting on an extension dialog needs the live view now,
      // not after its first prompt returns.
      await expect
        .poll(() =>
          browser.document
            .querySelector("#composer")
            ?.getAttribute("data-session-id"),
        )
        .toBe("new-1");
      await expect.poll(() => prompt.mock.calls.length).toBe(1);
      expect(area(browser)).toBe(input);
      expect(area(browser).value).toBe("third draft");
      expect(area(browser).selectionStart).toBe(3);
      expect(area(browser).selectionEnd).toBe(5);
      // HTMX can insert the replacement before it mounts the composer.
      await expect.poll(() => sending(browser)).toContain("1 waiting");
    } finally {
      create.resolve(undefined);
      preflight.resolve(undefined);
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(
      posts(browser).map((request) => new URL(request.url).pathname),
    ).toEqual(["/sessions", "/sessions/new-1/prompt"]);
    expect(prompt.mock.calls.map(([text]) => text)).toEqual([
      "first",
      "second",
    ]);
    expect(area(browser).value).toBe("third draft");
  });

  it("captures the next send during compaction and dispatches it after the result", async () => {
    const { app, workspace, prompt } = fixture();
    const finish = Promise.withResolvers<undefined>();
    const compact = vi
      .spyOn(workspace, "compact")
      .mockReturnValue(finish.promise);
    const browser = await openComposer(app, false);
    try {
      typeAndSend(browser, "/compact keep the decisions\nand the trade-offs");
      expect(area(browser).value).toBe("");
      typeAndSend(browser, "next during compact");
      expect(sending(browser)).toContain("1 waiting");
      expect(prompt).not.toHaveBeenCalled();
      await expect.poll(() => compact.mock.calls.length).toBe(1);
      expect(compact).toHaveBeenCalledExactlyOnceWith(
        "s1",
        "keep the decisions\nand the trade-offs",
      );
      expect(area(browser).value).toBe("");
      expect(posts(browser)).toHaveLength(1);
      typeDraft(browser, "new draft");
    } finally {
      finish.reject(new Error("Compaction failed"));
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(prompt.mock.calls.map(([text]) => text)).toEqual([
      "next during compact",
    ]);
    expect(notices(browser)).toContain("Compaction failed");
    expect(area(browser).value).toBe("new draft");
    expect(restore(browser).disabled).toBe(true);
    typeDraft(browser, "");
    restore(browser).click();
    expect(area(browser).value).toBe(
      "/compact keep the decisions\nand the trade-offs",
    );
    expect(posts(browser)).toHaveLength(2);
  });

  it("delivers first-session sends to their captured destination after navigation", async () => {
    const { app, prompt } = fixture();
    const create = Promise.withResolvers<undefined>();
    const browser = await openComposer(app, true, async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/sessions"
      )
        await create.promise;
      return app.request(request);
    });
    try {
      typeAndSend(browser, "first");
      typeAndSend(browser, "second");
      browser.window.eval(`document.querySelector('#row-s1 a').click()`);
      await expect
        .poll(() =>
          browser.document
            .querySelector("#composer")
            ?.getAttribute("data-session-id"),
        )
        .toBe("s1");
      browser.window.eval(
        `document.querySelector('a[data-session-link]').click()`,
      );
      await expect.poll(() => browser.window.location.pathname).toBe("/new");
      typeDraft(browser, "independent new conversation");
    } finally {
      create.resolve(undefined);
    }
    await expect.poll(() => prompt.mock.calls.length).toBe(2);
    expect(browser.window.location.pathname).toBe("/new");
    expect(area(browser).value).toBe("independent new conversation");
    expect(
      posts(browser).map((request) => new URL(request.url).pathname),
    ).toEqual(["/sessions", "/sessions/new-1/prompt"]);
  });

  it("restores a rejected image and skill snapshot without sending it or stealing a newer draft", async () => {
    const { app, prompt } = fixture();
    const first = Promise.withResolvers<never>();
    prompt.mockReturnValueOnce(first.promise);
    const skill = { id: "/repo/.pi/skills/read/SKILL.md", name: "read" };
    const browser = await openComposer(app, false, undefined, {
      afterMarkup(window) {
        window.localStorage.setItem(
          "web-pi:draft-skills:s1",
          JSON.stringify([skill]),
        );
      },
    });
    const file = await attach(browser);
    const skills = required(
      browser.document.querySelector<HTMLInputElement>("#composer-skills"),
    );
    try {
      typeAndSend(browser, "  review this screenshot  ");
      expect(area(browser).value).toBe("");
      expect(file.files).toHaveLength(0);
      expect(skills.value).toBe("[]");
      typeAndSend(browser, "second without attachments");
      typeDraft(browser, "new draft");
    } finally {
      // Make sure the pending promise is already owned by the fake runtime.
      await expect.poll(() => prompt.mock.calls.length).toBe(1);
      first.reject(new Error("Selected skill is unavailable"));
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(notices(browser)).toContain("Selected skill is unavailable");
    expect(restore(browser).disabled).toBe(true);
    expect(area(browser).value).toBe("new draft");
    expect(prompt.mock.calls[0]).toEqual([
      "  review this screenshot  ",
      expect.objectContaining({ skills: [skill] }),
    ]);
    expect(prompt.mock.calls[1]).toEqual([
      "second without attachments",
      { images: [], behavior: "steer" },
    ]);
    typeDraft(browser, "");
    restore(browser).click();
    expect(area(browser).value).toBe("  review this screenshot  ");
    expect(skills.value).toBe(JSON.stringify([skill]));
    await expectImage(file);
    expect(posts(browser)).toHaveLength(2);
  });

  it("keeps a later send recoverable when new-session creation fails", async () => {
    const { app, openSpy } = fixture();
    const create = Promise.withResolvers<never>();
    openSpy.mockReturnValueOnce(create.promise);
    const browser = await openComposer(app, true);
    try {
      typeAndSend(browser, "first draft");
      typeAndSend(browser, "second draft");
      await expect.poll(() => openSpy.mock.calls.length).toBe(1);
    } finally {
      create.reject(new Error("Cannot start in this folder"));
    }
    await expect.poll(() => sending(browser)).toBe("");
    expect(posts(browser)).toHaveLength(1);
    const recovery =
      browser.document.querySelector("#composer-recovery")?.textContent;
    expect(recovery).toContain("first draft");
    expect(recovery).toContain("second draft");
    expect(area(browser).value).toBe("");
  });

  it("carries earlier recovery entries into a successful first-session handoff", async () => {
    const { app, openSpy } = fixture();
    openSpy.mockRejectedValueOnce(new Error("Cannot start in this folder"));
    const browser = await openComposer(app, true);
    await finished(browser, () => {
      typeAndSend(browser, "failed first attempt");
    });
    expect(
      browser.document.querySelector("#composer-recovery")?.textContent,
    ).toContain("failed first attempt");
    typeAndSend(browser, "successful first attempt");
    await expect
      .poll(() => browser.window.location.pathname)
      .toBe("/sessions/new-1");
    await expect
      .poll(
        () => browser.document.querySelector("#composer-recovery")?.textContent,
      )
      .toContain("failed first attempt");
    restore(browser).click();
    expect(area(browser).value).toBe("failed first attempt");
    expect(posts(browser)).toHaveLength(2);
  });

  it.each(["!", "!!", "/name"])(
    "does not dispatch invalid %s",
    async (text) => {
      const { app, prompt } = fixture();
      const browser = await openComposer(app, false);
      typeAndSend(browser, text);
      expect(area(browser).value).toBe(text);
      expect(notices(browser)).toMatch(/Usage|Type a shell command/);
      expect(prompt).not.toHaveBeenCalled();
      expect(posts(browser)).toHaveLength(0);
    },
  );

  it.each(["/name title", "/reload"])(
    "accepts %s without prompting and preserves its notice on a new session",
    async (text) => {
      const { app, prompt } = fixture();
      const browser = await openComposer(app, true);
      await finished(browser, () => {
        typeAndSend(browser, text);
      });
      expect(area(browser).value).toBe("");
      expect(notices(browser)).toMatch(/Renamed|reloaded/);
      expect(prompt).not.toHaveBeenCalled();
      await expect
        .poll(() => browser.window.location.pathname)
        .toBe("/sessions/new-1");
      await expect.poll(() => notices(browser)).toMatch(/Renamed|reloaded/);
    },
  );

  it.each(["/session", "/copy"])(
    "keeps unavailable local builtin %s in a new composer",
    async (text) => {
      const { app } = fixture();
      const browser = await openComposer(app, true);
      typeAndSend(browser, text);
      expect(area(browser).value).toBe(text);
      expect(notices(browser)).toMatch(/first|No answer/);
      expect(posts(browser)).toHaveLength(0);
    },
  );

  it.each([false, true])(
    "clears an accepted submission once before promotion (new: %s)",
    async (fresh) => {
      const { app, prompt } = fixture();
      const browser = await openComposer(app, fresh);
      const image = await attach(browser);
      let clears = 0;
      area(browser).addEventListener("input", () => {
        if (area(browser).value === "") clears += 1;
      });
      await finished(browser, () => {
        typeAndSend(browser, "accepted");
      });
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(area(browser).value).toBe("");
      expect(image.files).toHaveLength(0);
      expect(clears).toBe(1);
      if (fresh) {
        await expect
          .poll(() => browser.window.location.pathname)
          .toBe("/sessions/new-1");
        expect(
          browser.window.localStorage.getItem("web-pi:draft:new-1"),
        ).toBeNull();
      }
    },
  );
});

describe("explicit startup choices from the rendered form", () => {
  it.each(["untouched", "shown model", "model", "thinking", "both"])(
    "submits only deliberate overrides to the runtime: %s",
    async (choice) => {
      const { app, world, openSpy } = fixture();
      const scoped = {
        ...FAKE_MODEL,
        id: "scoped",
        name: "Scoped model",
        pin: "high" as const,
      };
      const other = {
        ...FAKE_MODEL,
        id: "other",
        name: "Other model",
        pin: "low" as const,
      };
      world.models.list = () =>
        Promise.resolve({ models: [scoped, other], warnings: [] });
      world.models.listAvailable = () => Promise.resolve([scoped, other]);
      // Effective selection and disk writes are exercised through the real
      // adapter in composer-runtime.test.ts, never synthesized by this fake.
      const browser = await openComposer(app, true);
      expect(
        browser.document.querySelector(".composer-model-detail")?.textContent,
      ).toBe("thorough");
      const reasoning = () =>
        required(
          browser.document.querySelector<HTMLSelectElement>(
            ".composer-thinking-field select",
          ),
        );
      expect(reasoning().querySelector('option[value="auto"]')).toBeNull();
      if (choice === "thinking" || choice === "both") {
        reasoning().value = "medium";
        reasoning().dispatchEvent(
          new browser.window.Event("change", { bubbles: true }),
        );
      }
      const otherChosen = choice === "model" || choice === "both";
      const modelChosen = otherChosen || choice === "shown model";
      const thinkingChosen = choice === "thinking" || choice === "both";
      const modelId = otherChosen ? "other" : "scoped";
      if (modelChosen) {
        required(
          browser.document.querySelector<HTMLButtonElement>(
            `[data-model-name="${otherChosen ? "Other" : "Scoped"} model"]`,
          ),
        ).click();
        await expect
          .poll(
            () =>
              browser.document.querySelector<HTMLInputElement>('[name="model"]')
                ?.value,
          )
          .toBe(`fake/${modelId}`);
      }
      await finished(browser, () => {
        typeAndSend(browser, "hello");
      });
      const body = await required(posts(browser)[0]).formData();
      expect(body.get("model")).toBe(modelChosen ? `fake/${modelId}` : "");
      expect(body.get("thinking")).toBe(thinkingChosen ? "medium" : "");
      // One creation carries the choice; the prompt then opens that session
      // by id, which hands back the runtime just created.
      expect(openSpy.mock.calls).toEqual([
        [
          {
            cwd: "/repo",
            ...(modelChosen
              ? { model: { provider: "fake", id: modelId } }
              : {}),
            ...(thinkingChosen ? { thinkingLevel: "medium" } : {}),
          },
        ],
        [{ sessionId: "new-1" }],
      ]);
    },
  );
});

describe("new and existing dispatch", () => {
  for (const fresh of [false, true]) {
    it.each([
      ["ordinary text", false, "prompt"],
      ["", true, "prompt"],
      ["!echo safe", false, "bash"],
      ["!!echo private", false, "local bash"],
      ["/name title", false, "name"],
      ["/clone", true, "prompt"],
      ["/skill:example", false, "prompt"],
    ] as const)(
      `dispatches %s (new: ${String(fresh)})`,
      async (text, image, kind) => {
        const { app, workspace, prompt, bash, openSpy } = fixture();
        const rename = vi.spyOn(workspace, "rename");
        const body = new FormData();
        body.set("cwd", "/repo");
        body.set("text", text);
        if (image)
          body.append(
            "images[]",
            new Blob(["bytes"], { type: "image/png" }),
            "one.png",
          );
        const response = await app.request(
          fresh ? "/sessions" : "/sessions/s1/prompt",
          { method: "POST", headers: { "HX-Request": "true" }, body },
        );
        // A new session is created once; every command but a rename then
        // opens the session it runs in by id.
        expect(openSpy.mock.calls).toEqual([
          ...(fresh ? [[{ cwd: "/repo" }]] : []),
          ...(kind === "name" ? [] : [[{ sessionId: fresh ? "new-1" : "s1" }]]),
        ]);
        expect(prompt).toHaveBeenCalledTimes(kind === "prompt" ? 1 : 0);
        expect(bash).toHaveBeenCalledTimes(kind.includes("bash") ? 1 : 0);
        if (kind.includes("bash"))
          expect(bash).toHaveBeenCalledWith(
            text.replace(/^!!?/, ""),
            kind === "local bash",
          );
        if (kind === "name")
          expect(rename).toHaveBeenCalledWith(fresh ? "new-1" : "s1", "title");
        if (kind === "prompt")
          expect(prompt).toHaveBeenCalledWith(
            text,
            expect.objectContaining({
              images: image
                ? [{ data: "Ynl0ZXM=", mimeType: "image/png" }]
                : [],
            }),
          );
        expect(response.headers.get("X-Web-Pi-Submission")).toBe("accepted");
      },
    );
  }

  it.each([false, true])(
    "refuses to send local-only text with attachments to a model (new: %s)",
    async (fresh) => {
      const { app, prompt, bash, openSpy } = fixture();
      const body = new FormData();
      body.set("cwd", "/repo");
      body.set("text", "!!echo private");
      body.append(
        "images[]",
        new Blob(["bytes"], { type: "image/png" }),
        "one.png",
      );
      const response = await app.request(
        fresh ? "/sessions" : "/sessions/s1/prompt",
        { method: "POST", body },
      );
      expect(response.headers.get("X-Web-Pi-Submission")).toBeNull();
      expect(response.headers.get("HX-Trigger")).toContain(
        "Remove attachments",
      );
      expect(prompt).not.toHaveBeenCalled();
      expect(bash).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    },
  );

  it.each(["!", "!!", "/name", "/compact", "/clone", "/copy", "/session"])(
    "rejects unsupported empty-session input %s without creating a session",
    async (text) => {
      const { app, openSpy, prompt } = fixture();
      const response = await app.request("/sessions", {
        method: "POST",
        body: new URLSearchParams({ cwd: "/repo", text }),
      });
      expect(response.headers.get("X-Web-Pi-Submission")).toBeNull();
      expect(response.headers.get("HX-Trigger")).toContain("web-pi:toast");
      expect(openSpy).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
    },
  );
});
