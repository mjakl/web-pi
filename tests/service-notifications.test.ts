import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "web-pi-notify-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function start(socket?: string, signal = "SIGTERM") {
  return promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/service-notifications-fixture.ts", signal],
    {
      timeout: 10_000,
      env: {
        HOME: home,
        PI_CODING_AGENT_DIR: join(home, "agent"),
        WEB_PI_RUNTIME: "fake",
        WEB_PI_ROLE: "backend",
        WEB_PI_SOCKET: join(home, "backend.sock"),
        NOTIFY_SOCKET: socket,
        WATCHDOG_PID: "123",
        WATCHDOG_USEC: "1000",
      },
    },
  );
}

it("sends readiness and the main-only restriction together, never a descendant's STOPPING", async () => {
  const socket = join(home, "notifications");
  const child = start(socket);
  const { stderr } = await child;
  expect(await readFile(socket, "utf8")).toBe(
    `--ready --pid=${String(child.child.pid)} NOTIFYACCESS=main\n`,
  );
  expect(stderr).toBe("web-pi backend: shutting down (SIGTERM)\n");
});

it("skips the helper without a socket and still strips watchdog variables", async () => {
  const { stdout, stderr } = await start(undefined, "SIGINT");
  expect(stdout).not.toContain("readiness helper invoked");
  expect(stderr).toBe("web-pi backend: shutting down (SIGINT)\n");
});

it("fails startup without exposing the notification address on helper failure", async () => {
  await expect(
    start(join(home, "missing", "notifications")),
  ).rejects.toMatchObject({
    code: 1,
    stderr:
      "web-pi backend: shutting down (systemd readiness notification failed)\n",
  });
});
