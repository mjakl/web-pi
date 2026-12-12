import { createFakeWorld } from "@adapters/fake";
import { createPiProjectTrust } from "@adapters/pi/project-trust";
import { createWorkspace } from "@core/workspace";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createHarness, type Harness } from "./pi-harness.ts";

let h: Harness | undefined;

afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

function command(pi: ExtensionAPI) {
  pi.registerCommand("ps", { handler: () => Promise.resolve() });
}

function renderer(pi: ExtensionAPI) {
  pi.registerMessageRenderer("pi-processes:update", () => undefined);
}

function processes(pi: ExtensionAPI) {
  command(pi);
  renderer(pi);
}

it.each([
  { extensions: [command, renderer], names: ["ps"] },
  { extensions: [processes, command], names: ["ps:1", "ps:2"] },
])(
  "does not claim a split registration or duplicate aliases: $names",
  async ({ extensions, names }) => {
    h = await createHarness({ extensions });
    const menu = await h.runtime.resources.commands(h.cwd);
    const live = await h.open();
    for (const commands of [menu, live.commands()]) {
      expect(
        commands.filter((c) => c.name.startsWith("ps")).map((c) => c.name),
      ).toEqual(names);
      expect(commands.some((c) => c.processDialog)).toBe(false);
    }
  },
);

it("checks the stopped session's trust-gated preparation and respects invalidation", async () => {
  h = await createHarness();
  const { runtime, cwd, agentDir } = h;
  const dir = join(cwd, ".pi", "extensions");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "processes.js");
  await writeFile(
    path,
    `export default function(pi) {
    pi.registerMessageRenderer("pi-processes:update", () => undefined);
    pi.registerCommand("ps", { handler: async () => {} });
  }`,
  );
  const at = new Date().toISOString();
  const workspace = createWorkspace({
    ...createFakeWorld({
      sessions: [
        {
          summary: {
            id: "saved",
            cwd,
            createdAt: at,
            modifiedAt: at,
            fileSize: 1,
          },
          entries: [],
        },
      ],
    }),
    runtime,
    resources: runtime.resources,
  });
  const dialog = () => workspace.sessionProcesses("saved");
  expect(await dialog()).toBeUndefined();
  await createPiProjectTrust({ agentDir }).trust(cwd);
  expect(await dialog()).toEqual({ cwd, processes: [] });
  await rm(join(agentDir, "trust.json"));
  expect(await dialog()).toBeUndefined();
  await createPiProjectTrust({ agentDir }).trust(cwd);
  expect(await dialog()).toBeDefined();
  await rm(path);
  runtime.models.invalidate(cwd);
  expect(await dialog()).toBeUndefined();
  expect(runtime.live()).toHaveLength(0);
});

it("uses each live owner's /ps until reload, not another session or a new preparation", async () => {
  let enabled = true;
  h = await createHarness({
    extensions: [
      (pi) => {
        if (enabled) processes(pi);
      },
    ],
  });
  const { runtime, catalog } = h;
  const workspace = createWorkspace({
    ...createFakeWorld(),
    sessions: catalog,
    runtime,
    resources: runtime.resources,
  });
  const owner = await h.open();
  enabled = false;
  const other = await h.open();
  expect(await workspace.sessionProcesses(other.id)).toBeUndefined();
  expect(await workspace.sessionProcesses(owner.id)).toBeDefined();
  await owner.reload();
  expect(await workspace.sessionProcesses(owner.id)).toBeUndefined();
});
