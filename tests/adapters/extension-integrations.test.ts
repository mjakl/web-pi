import { createPiProjectTrust } from "@adapters/pi/project-trust";
import { NO_INTEGRATIONS } from "@core/ports";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createHarness, gate, type Harness } from "./pi-harness.ts";

let h: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await h?.dispose();
  h = undefined;
});

function processes(pi: ExtensionAPI) {
  pi.registerMessageRenderer("pi-processes:update", () => undefined);
  pi.registerCommand("ps", { handler: () => Promise.resolve() });
}

it("detects registered capabilities before binding, then only on the owner", async () => {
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
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
  expect(loads).toBe(1);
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
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  expect((await cached()).processes).toBe(true);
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
  runtime.models.invalidate();
  finish.open();
  expect(await pending).toEqual(NO_INTEGRATIONS);
  expect(await runtime.resources.integrations(cwd, "cached")).toEqual(
    NO_INTEGRATIONS,
  );
});
