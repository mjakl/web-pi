import { createFakeWorld, userEntry } from "@adapters/fake";
import {
  extensionHistory,
  processStart,
} from "@adapters/fake/extension-history";
import { createPiProjectTrust } from "@adapters/pi/project-trust";
import { NO_INTEGRATIONS } from "@core/ports";
import { createWorkspace } from "@core/workspace";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createHarness, gate, type Harness } from "./pi-harness.ts";

let h: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await h?.dispose();
  h = undefined;
});

function processes(pi: ExtensionAPI) {
  pi.registerMessageRenderer("pi-processes:update", () => undefined);
  pi.registerCommand("ps", { handler: () => Promise.resolve() });
}

it("keeps the discovered display flags but not the claimed services", async () => {
  let loads = 0;
  h = await createHarness({
    extensions: [
      processes,
      (pi) => {
        loads++;
        for (const name of ["pi_exa_fetch", "subagent"]) {
          pi.registerTool({
            name,
            label: name,
            description: name,
            defaultActive: false,
            parameters: { type: "object", properties: {} },
            execute: () => Promise.resolve({ content: [], details: undefined }),
          });
        }
      },
    ],
  });
  const { runtime, cwd } = h;
  const all = { processes: true, exa: true, subagent: true };
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(loads).toBe(0);
  await runtime.models.list(cwd);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(all);
  const session = await h.open();
  expect(session.snapshot().status.integrations).toEqual(all);
  expect(await runtime.resources.integrations(cwd, "current")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(all);
  expect(loads).toBe(1);
  await session.reload();
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
});

it("keeps saved card flags past expiry until active discovery replaces them", async () => {
  let loads = 0;
  h = await createHarness({
    extensions: [
      (pi) => {
        loads++;
        if (loads === 1) processes(pi);
      },
    ],
  });
  const { runtime, cwd } = h;
  const cached = () => runtime.resources.integrations(cwd, "cached");
  await runtime.models.list(cwd);
  expect((await cached()).processes).toBe(true);
  expect((await runtime.resources.integrations(cwd, "current")).processes).toBe(
    true,
  );
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  expect((await cached()).processes).toBe(true);
  expect(await runtime.resources.integrations(cwd, "current")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(loads).toBe(1);
  expect(await runtime.resources.integrations(cwd, "prepare")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(loads).toBe(2);
  expect(await cached()).toEqual(NO_INTEGRATIONS);
});

it("does not reuse a trusted project after a trust change or invalidation", async () => {
  let loads = 0;
  h = await createHarness({
    extensions: [
      () => {
        loads++;
      },
    ],
  });
  const { runtime, cwd, agentDir } = h;
  const dir = join(cwd, ".pi", "extensions");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "processes.js"),
    `export default function(pi) {
    pi.registerMessageRenderer("pi-processes:update", () => undefined);
    pi.registerCommand("ps", { handler: async () => {} });
  }`,
  );
  const cached = () => runtime.resources.integrations(cwd, "cached");
  const prepare = () => runtime.resources.integrations(cwd, "prepare");
  expect(await prepare()).toEqual(NO_INTEGRATIONS);
  await createPiProjectTrust({ agentDir }).trust(cwd);
  expect((await prepare()).processes).toBe(true);
  expect((await cached()).processes).toBe(true);
  await rm(join(agentDir, "trust.json"));
  expect(await cached()).toEqual(NO_INTEGRATIONS);
  expect(loads).toBe(2);
  await createPiProjectTrust({ agentDir }).trust(cwd);
  expect((await prepare()).processes).toBe(true);
  runtime.models.invalidate(cwd);
  expect(await cached()).toEqual(NO_INTEGRATIONS);
  expect(loads).toBe(3);
});

it("does not resurrect a preparation invalidated while the factory ran", async () => {
  const started = gate();
  const finish = gate();
  h = await createHarness({
    extensions: [
      async (pi) => {
        processes(pi);
        started.open();
        await finish.wait;
      },
    ],
  });
  const { runtime, cwd } = h;
  const pending = runtime.resources.integrations(cwd, "prepare");
  await started.wait;
  const listing = runtime.models.list(cwd);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
  runtime.models.invalidate();
  finish.open();
  await expect(listing).rejects.toThrow("Folder preparation changed");
  expect(await pending).toEqual(NO_INTEGRATIONS);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
});

it("keeps deferred and observed cards after another tab claims the loader, but checks /ps afresh", async () => {
  let loads = 0;
  h = await createHarness({
    extensions: [
      (pi) => {
        if (++loads === 1) processes(pi);
      },
    ],
  });
  const { runtime, cwd } = h;
  const start = processStart("start", {
    id: "proc_1",
    name: "build",
    command: "pnpm build",
    pid: 42,
    startTime: 1000,
    log: "/tmp/build.log",
  });
  const entries = [
    userEntry("u", null, "build"),
    ...extensionHistory("a", "u", [start]),
  ];
  const at = new Date().toISOString();
  const world = createFakeWorld({
    sessions: [
      {
        summary: {
          id: "saved",
          cwd,
          createdAt: at,
          modifiedAt: at,
          fileSize: 1024,
        },
        entries,
      },
    ],
  });
  const workspace = createWorkspace({
    ...world,
    runtime,
    models: runtime.models,
    resources: runtime.resources,
  });
  const view = await workspace.viewSession("saved");
  if (!view?.savedObservation) throw new Error("Expected saved session");
  const card = { blocks: [{ call: { process: { action: "start" } } }] };
  expect(view.items[1]).toMatchObject(card);
  const other = await h.open();
  expect(
    await workspace.toolCall("saved", "start-result", "start"),
  ).toMatchObject({ process: { action: "start" } });
  entries.push(userEntry("next", "start-result", "next"));
  expect(
    await workspace.observeSavedSession("saved", view.savedObservation),
  ).toMatchObject({
    kind: "changed",
    view: { items: [{ kind: "user" }, card, { kind: "user" }] },
  });
  expect(
    (await workspace.viewSession("saved", { before: "next" }))?.items[1],
  ).toMatchObject(card);
  expect(loads).toBe(1);
  expect(await workspace.sessionProcesses("saved")).toBeUndefined();
  expect(loads).toBe(2);
  expect(other.snapshot().status.integrations.processes).toBe(true);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
});

it("retains flags after four other preparations but only for the last 64 folders", async () => {
  const factory = vi.fn(processes);
  h = await createHarness({ extensions: [factory] });
  const { runtime, cwd } = h;
  const cached = (folder: string) =>
    runtime.resources.integrations(folder, "cached");
  await runtime.models.list(cwd);
  for (let i = 1; i <= 64; i++) {
    const folder = join(cwd, String(i));
    await mkdir(folder);
    await runtime.resources.integrations(folder, "prepare");
    if (i === 4) {
      expect(await runtime.resources.integrations(cwd, "current")).toEqual(
        NO_INTEGRATIONS,
      );
      expect((await cached(cwd)).processes).toBe(true);
    }
    if (i === 63) expect((await cached(cwd)).processes).toBe(true);
  }
  expect(await cached(cwd)).toEqual(NO_INTEGRATIONS);
  expect((await cached(join(cwd, "1"))).processes).toBe(true);
  runtime.models.invalidate();
  expect(await cached(join(cwd, "1"))).toEqual(NO_INTEGRATIONS);
  expect(factory).toHaveBeenCalledTimes(65);
});

it("ignores OAuth rotation and model preferences for display, not extension settings", async () => {
  const factory = vi.fn(processes);
  h = await createHarness({ extensions: [factory] });
  const { runtime, cwd, agentDir } = h;
  const project = join(cwd, ".pi");
  await mkdir(project);
  await writeFile(join(project, "settings.json"), "{}");
  await createPiProjectTrust({ agentDir }).trust(cwd);
  const cached = () => runtime.resources.integrations(cwd, "cached");
  const auth = (access: string) =>
    writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({
        fixture: {
          type: "oauth",
          access,
          refresh: "fixture",
          expires: Date.now() + 60_000,
        },
      }),
    );
  await auth("before");
  await runtime.models.list(cwd);
  await auth("after");
  expect((await cached()).processes).toBe(true);
  expect(factory).toHaveBeenCalledTimes(1);
  await runtime.models.list(cwd);
  expect(factory).toHaveBeenCalledTimes(2);
  for (const dir of [agentDir, project]) {
    const path = join(dir, "settings.json");
    await writeFile(path, JSON.stringify({ enabledModels: ["scripted/*"] }));
    expect((await cached()).processes).toBe(true);
    await writeFile(path, JSON.stringify({ extensions: ["-builtin:mcp"] }));
    expect(await cached()).toEqual(NO_INTEGRATIONS);
    await runtime.models.list(cwd);
    expect((await cached()).processes).toBe(true);
  }
  expect(factory).toHaveBeenCalledTimes(4);
});

it("does not let a slow load overwrite newer registrations", async () => {
  const started = gate();
  const finish = gate();
  let loads = 0;
  h = await createHarness({
    extensions: [
      async (pi) => {
        if (++loads === 1) {
          processes(pi);
          started.open();
          await finish.wait;
        }
      },
    ],
  });
  const { runtime, cwd, agentDir } = h;
  const pending = runtime.resources.integrations(cwd, "prepare");
  await started.wait;
  await writeFile(join(agentDir, "auth.json"), "{ }");
  await runtime.models.list(cwd);
  finish.open();
  expect(await pending).toEqual(NO_INTEGRATIONS);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(loads).toBe(2);
});

it("an explicit folder refresh replaces the flags even before expiry", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  let enabled = true;
  h = await createHarness({
    extensions: [
      (pi) => {
        if (enabled) processes(pi);
      },
    ],
  });
  const { runtime, cwd } = h;
  await runtime.models.list(cwd);
  expect((await runtime.resources.integrations(cwd, "cached")).processes).toBe(
    true,
  );
  enabled = false;
  await runtime.models.refresh(cwd, new AbortController().signal);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(await runtime.resources.integrations(cwd, "prepare")).toEqual(
    NO_INTEGRATIONS,
  );
});
