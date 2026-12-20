// Folder choice for new sessions: worktrees, the folder picker, preference
// cookies and folder-scoped drafts.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HTMLElement, HTMLFormElement } from "happy-dom";
import { expect, it, onTestFinished } from "vitest";
import {
  click,
  displayed,
  draft,
  fixture,
  text,
} from "#/web/fixtures/session-navigation";

it("selects a worktree on the blank composer and retains it after opening old sessions", async () => {
  const b = await fixture();
  b.world.projects.resolve = (cwd) =>
    Promise.resolve({
      root: "/fixture",
      branch: cwd === "/fixture.wt" ? "topic" : null,
      isWorktree: cwd === "/fixture.wt",
      isTopLevel: cwd !== "/fixture.wt",
    });
  draft(b, "session draft");
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await displayed(b, "");
  await b.window.eval(
    `htmx.ajax('GET','/new?cwd=%2Ffixture.wt',{source:'#project-select',target:'#session-region',swap:'outerHTML'})`,
  );
  expect(
    b.document.querySelector("#project-select")?.getAttribute("data-cwd"),
  ).toBe("/fixture.wt");
  const settingsUrl = new URL(
    b.document.querySelector("[data-settings-link]")?.getAttribute("href") ??
      "",
    b.window.location.href,
  );
  expect(settingsUrl.searchParams.get("session")).toBe("");
  expect(settingsUrl.searchParams.get("cwd")).toBe("/fixture.wt");
  click(b, "s1");
  await displayed(b, "s1");
  const sessionSettingsUrl = new URL(
    b.document.querySelector("[data-settings-link]")?.getAttribute("href") ??
      "",
    b.window.location.href,
  );
  expect(sessionSettingsUrl.searchParams.get("session")).toBe("s1");
  expect(sessionSettingsUrl.searchParams.get("cwd")).toBe("/fixture");
  expect(text(b)).toBe("session draft");
  expect(b.document.querySelector("#project-select")).toBeNull();
  expect(b.document.cookie).toContain("web-pi-cwd=%2Ffixture.wt");
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await displayed(b, "");
  expect(b.document.querySelector("main")?.getAttribute("data-cwd")).toBe(
    "/fixture.wt",
  );
  expect(text(b)).toBe("");
  expect(b.window.location.search).toBe("?cwd=%2Ffixture.wt");
  await expect
    .poll(() =>
      b.document.querySelector("#file-explorer")?.getAttribute("data-cwd"),
    )
    .toBe("/fixture.wt");
  expect(
    b.document.querySelector("#file-explorer")?.getAttribute("hx-get"),
  ).toBe("/files/explorer?cwd=%2Ffixture.wt");
});

it("rejects a late folder-picker response without committing preference cookies", async () => {
  const release = Promise.withResolvers<undefined>();
  let started = false;
  let cookie: string | null | undefined;
  const b = await fixture((transport) => async (request) => {
    if (new URL(request.url).search !== "?cwd=%2Fstale")
      return transport(request);
    started = true;
    await release.promise;
    const response = await transport(request);
    cookie = response.headers.get("Set-Cookie");
    return response;
  });
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await displayed(b, "");
  void b.window.eval(
    `htmx.ajax('GET','/new?cwd=%2Fstale',{source:'#project-select',target:'#session-region',swap:'outerHTML'})`,
  );
  await expect.poll(() => started).toBe(true);
  click(b, "s2");
  await displayed(b, "s2");
  release.resolve(undefined);
  await expect.poll(() => cookie).toBeNull();
  expect(b.document.querySelector("#project-select")).toBeNull();
  expect(b.document.cookie).toContain("web-pi-cwd=%2Ffixture");
  expect(
    b.document.querySelector("main")?.getAttribute("data-session-id"),
  ).toBe("s2");
});

it("does not change the remembered session when Settings mounts its own page", async () => {
  const b = await fixture();
  expect(b.document.cookie).toContain("web-pi-session=s1");
  await b.window.eval(
    `htmx.ajax('GET','/settings',{target:'body',swap:'outerHTML'})`,
  );
  expect(b.document.querySelector("main.settings-page")).not.toBeNull();
  expect(b.document.querySelector("#session-region")).toBeNull();
  expect(b.document.querySelector(".settings-back")?.getAttribute("href")).toBe(
    "/sessions/s1",
  );
  expect(b.document.cookie).toContain("web-pi-session=s1");
});

it("restores folder-scoped new drafts and refreshes sidebar context on native Back", async () => {
  const b = await fixture();
  const other = b.world.store.get("s3");
  if (!other) throw new Error("Missing fixture session");
  other.summary.cwd = "/other";
  const shell = b.document.querySelector("#session-sidebar");
  const files = b.document.querySelector("#file-panel");
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await displayed(b, "");
  draft(b, "new in fixture", "fixture image");
  await b.window.eval(
    `htmx.ajax('GET','/new?cwd=%2Fother',{source:'#project-select',target:'#session-region',swap:'outerHTML',push:'/new?cwd=%2Fother'})`,
  );
  await expect
    .poll(() => b.document.querySelector("main")?.getAttribute("data-cwd"))
    .toBe("/other");
  expect(text(b)).toBe("");
  draft(b, "new in other", "other image");
  await b.workspace.send("s3", "background in other");
  await expect
    .poll(() => b.document.querySelector("#row-s3")?.textContent)
    .toContain("2 msgs");
  expect(
    b.document.querySelector("#project-select")?.getAttribute("title"),
  ).toBe("/other");
  b.window.history.back();
  await expect
    .poll(() => b.document.querySelector("main")?.getAttribute("data-cwd"))
    .toBe("/fixture");
  expect(text(b)).toBe("new in fixture");
  await expect
    .poll(() =>
      b.document.querySelector("#project-select")?.getAttribute("title"),
    )
    .toBe("/fixture");
  expect(
    await b.window.eval(
      `document.querySelector('#image-input').files[0].text()`,
    ),
  ).toBe("fixture image");
  b.window.history.forward();
  await expect
    .poll(() => b.document.querySelector("main")?.getAttribute("data-cwd"))
    .toBe("/other");
  expect(text(b)).toBe("new in other");
  expect(b.document.querySelector("#session-sidebar")).toBe(shell);
  expect(b.document.querySelector("#file-panel")).toBe(files);
});

it("uses the existing directory menu and custom-folder picker before creating a session", async () => {
  const unknown = await mkdtemp(join(tmpdir(), "web-pi-new-directory-"));
  // Registered before the page, so the page closes before the folder goes.
  onTestFinished(() => rm(unknown, { recursive: true, force: true }));
  const b = await fixture();
  const other = b.world.store.get("s3");
  if (!other) throw new Error("missing fixture");
  other.summary.cwd = "/other";
  b.document.querySelector<HTMLElement>("a[data-session-link]")?.click();
  await displayed(b, "");
  // happy-dom has no native popover actions; deliver the platform toggle.
  b.window.eval(
    `document.querySelector('#sidebar-project-menu').dispatchEvent(new Event('toggle'))`,
  );
  await expect
    .poll(() => b.document.querySelector('.project-folder-row[title="/other"]'))
    .not.toBeNull();
  b.document
    .querySelector<HTMLElement>('.project-folder-row[title="/other"]')
    ?.click();
  await expect
    .poll(() => b.document.querySelector("main")?.getAttribute("data-cwd"))
    .toBe("/other");
  await displayed(b, "");
  await expect.poll(() => b.document.cookie).toContain("web-pi-cwd=%2Fother");
  expect(b.world.runtime.live()).toHaveLength(0);
  b.window.eval(
    `document.querySelector('#sidebar-project-menu').dispatchEvent(new Event('toggle'))`,
  );
  await expect
    .poll(() => b.document.querySelector('[hx-get="/workspaces/picker"]'))
    .not.toBeNull();
  b.document
    .querySelector<HTMLElement>('[hx-get="/workspaces/picker"]')
    ?.click();
  await expect
    .poll(() => b.document.querySelector("#directory-picker"))
    .not.toBeNull();
  await b.window.eval(
    `htmx.ajax('POST','/workspaces/validate',{source:'#directory-picker',values:{cwd:${JSON.stringify(unknown)}},swap:'none'})`,
  );
  await expect
    .poll(() => b.document.querySelector("main")?.getAttribute("data-cwd"))
    .toBe(unknown);
  await displayed(b, "");
  expect(b.document.querySelector("#directory-picker")).toBeNull();
  expect(
    b.document.querySelector("#project-select")?.getAttribute("title"),
  ).toBe(unknown);
  await expect
    .poll(
      () =>
        b.document
          .querySelector("#session-region")
          ?.classList.contains("htmx-added") === false,
    )
    .toBe(true);
  draft(b, "create in the chosen folder");
  b.document.querySelector<HTMLFormElement>("#composer")?.requestSubmit();
  await displayed(b, "new-1");
  expect((await b.workspace.row("new-1"))?.summary.cwd).toBe(unknown);
});

it("assigns the current folder while projects are pending, then selects and clears without listing projects", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "web-pi-favorite-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const release = Promise.withResolvers<undefined>();
  let menus = 0;
  const b = await fixture((transport) => async (request) => {
    if (new URL(request.url).pathname === "/sidebar/projects") {
      menus++;
      await release.promise;
    }
    return transport(request);
  });
  const button = (selector: string) =>
    b.document.querySelector<HTMLElement>(selector);
  expect(button("#directory-favorites")).toBeNull();
  b.document.cookie = `web-pi-cwd=${encodeURIComponent(cwd)}; path=/`;
  button("a[data-session-link]")?.click();
  await displayed(b, "");
  draft(b, "favorite draft");
  expect(b.document.querySelectorAll(".favorite-add")).toHaveLength(2);
  expect(menus).toBe(0);
  try {
    b.window.eval(
      `document.querySelector('#favorite-menu-1').dispatchEvent(new Event('toggle'))`,
    );
    await expect.poll(() => menus).toBe(1);
    const useCurrent = button("#favorite-menu-1 button");
    expect(useCurrent?.textContent).toBe("Use current directory");
    useCurrent?.focus();
    useCurrent?.click();
    await expect.poll(() => button(".favorite-select")?.title).toBe(cwd);
    await displayed(b, "");
    expect(b.world.webSettings.get().directoryFavorites).toEqual([null, cwd]);
    expect(button(".favorite-select")?.getAttribute("aria-current")).toBe(
      "true",
    );
    expect(button("#favorite-menu-0 button")?.hasAttribute("disabled")).toBe(
      true,
    );
    await expect.poll(() => b.document.activeElement?.id).toBe("composer-text");
    expect(text(b)).toBe("favorite draft");
  } finally {
    release.resolve(undefined);
  }
  await b.window.eval(
    `htmx.ajax('GET','/new?cwd=%2Ffixture',{source:'#project-select',target:'#session-region',swap:'outerHTML'})`,
  );
  draft(b, "other draft");
  button(".favorite-select")?.focus();
  button(".favorite-select")?.click();
  await expect.poll(() => text(b)).toBe("favorite draft");
  await expect.poll(() => b.document.activeElement?.id).toBe("composer-text");
  expect(b.document.cookie).toContain(`web-pi-cwd=${encodeURIComponent(cwd)}`);
  const composer = button("#composer-text");
  button(".favorite-clear")?.click();
  await expect
    .poll(() => b.document.querySelectorAll(".favorite-add").length)
    .toBe(2);
  expect(b.world.webSettings.get().directoryFavorites).toEqual([null, null]);
  expect(button("#composer-text")).toBe(composer);
  expect(button("main")?.dataset["cwd"]).toBe(cwd);
  expect(menus).toBe(1);
});

it("keeps the slot through custom path navigation, not after cancel or in the ordinary picker", async () => {
  const root = await mkdtemp(join(tmpdir(), "web-pi-favorite-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const child = await mkdtemp(join(root, "child-"));
  const b = await fixture();
  const button = (selector: string) =>
    b.document.querySelector<HTMLElement>(selector);
  b.document.cookie = `web-pi-cwd=${encodeURIComponent(root)}; path=/`;
  button("a[data-session-link]")?.click();
  await displayed(b, "");
  async function custom(menu: string) {
    b.window.eval(
      `document.querySelector('${menu}').dispatchEvent(new Event('toggle'))`,
    );
    const selector = `${menu} [hx-get^="/workspaces/picker"]`;
    await expect.poll(() => button(selector)).not.toBeNull();
    button(selector)?.click();
    await expect
      .poll(() => button("#directory-picker[data-upgraded]"))
      .not.toBeNull();
  }
  await custom("#favorite-menu-0");
  b.window.eval(`document.querySelector('#directory-picker').close()`);
  await expect.poll(() => button("#directory-picker")).toBeNull();
  await custom("#sidebar-project-menu");
  expect(button('#directory-picker [name="favorite"]')).toBeNull();
  b.window.eval(`document.querySelector('#directory-picker').close()`);
  await expect.poll(() => button("#directory-picker")).toBeNull();
  expect(b.world.webSettings.get().directoryFavorites).toEqual([null, null]);
  await custom("#favorite-menu-1");
  button(".directory-picker-entry")?.click();
  await expect
    .poll(() =>
      button(
        "#directory-picker-panel:not(.htmx-added) #directory-path",
      )?.getAttribute("value"),
    )
    .toBe(child);
  button('#directory-picker [hx-post="/workspaces/validate"]')?.click();
  await expect.poll(() => button("main")?.dataset["cwd"]).toBe(child);
  expect(b.world.webSettings.get().directoryFavorites).toEqual([null, child]);
  expect(button("#directory-picker")).toBeNull();
  await expect.poll(() => b.document.activeElement?.id).toBe("composer-text");
});

it("filters the assignment menu independently and assigns a grouped worktree to the empty position", async () => {
  const root = await mkdtemp(join(tmpdir(), "web-pi-favorite-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const child = await mkdtemp(join(root, "topic-"));
  const b = await fixture();
  const first = b.world.store.get("s1");
  if (!first) throw new Error("missing fixture");
  for (const [i, cwd] of [
    root,
    child,
    ...Array.from({ length: 8 }, (_, n) => `/other-${String(n)}`),
  ].entries()) {
    const id = `project-${String(i)}`;
    b.world.store.set(id, {
      summary: { ...first.summary, id, cwd },
      entries: [],
    });
  }
  b.world.projects.resolve = (cwd) =>
    Promise.resolve({
      root: cwd === child ? root : cwd,
      isWorktree: cwd === child,
      isTopLevel: true,
      branch: null,
    });
  b.world.webSettings.update({ directoryFavorites: [null, root] });
  const find = (selector: string) =>
    b.document.querySelector<HTMLElement>(selector);
  find("a[data-session-link]")?.click();
  await displayed(b, "");
  for (const menu of ["#sidebar-project-menu", "#favorite-menu-0"]) {
    b.window.eval(
      `document.querySelector('${menu}').dispatchEvent(new Event('toggle'))`,
    );
    await expect
      .poll(() =>
        find(`${menu} .menu-filter-row:not(.htmx-added) [data-project-filter]`),
      )
      .not.toBeNull();
  }
  const ids = [
    ...b.document.querySelectorAll(".new-session-directory [id]"),
  ].map((node) => node.id);
  expect(new Set(ids).size).toBe(ids.length);
  b.window.eval(
    `{ const filter = document.querySelector('#favorite-menu-0 [data-project-filter]'); filter.value = 'web-pi-favorite'; filter.dispatchEvent(new Event('input',{bubbles:true})); }`,
  );
  expect(find('#favorite-menu-0 [data-project-key="/fixture"]')?.hidden).toBe(
    true,
  );
  expect(
    find('#sidebar-project-menu [data-project-key="/fixture"]')?.hidden,
  ).toBe(false);
  expect(
    find(`#favorite-menu-0 button[title="${root}"]`)?.hasAttribute("disabled"),
  ).toBe(true);
  find(
    `#favorite-menu-0 details .project-folder-child[title="${child}"]`,
  )?.click();
  await expect.poll(() => find("main")?.dataset["cwd"]).toBe(child);
  expect(b.world.webSettings.get().directoryFavorites).toEqual([child, root]);
  expect(b.document.querySelectorAll(".favorite-select")).toHaveLength(2);
});
