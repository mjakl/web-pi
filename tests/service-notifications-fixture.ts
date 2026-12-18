import { strict as assert } from "node:assert";
import childProcess, { type ExecFileSyncOptions } from "node:child_process";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

// A private file stands in for the manager. Both the readiness helper and an
// ordinary descendant try to notify it; neither calls systemd-notify.
const notify = `
  const { NOTIFY_SOCKET, WATCHDOG_PID, WATCHDOG_USEC } = process.env;
  if (NOTIFY_SOCKET) require('node:fs').appendFileSync(NOTIFY_SOCKET, process.argv.slice(1).join(' ') + '\\n');
  if (WATCHDOG_PID || WATCHDOG_USEC) process.exit(2);
`;
const run = childProcess.execFileSync;
mock.method(
  childProcess,
  "execFileSync",
  (file: string, args: string[], options: ExecFileSyncOptions) => {
    if (file !== "/usr/bin/systemd-notify") return run(file, args, options);
    process.stdout.write("readiness helper invoked\n");
    return run(process.execPath, ["-e", notify, "--", ...args], options);
  },
);
syncBuiltinESMExports();

let checked = false;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith("/server-runtime.js")) {
      for (const key of ["NOTIFY_SOCKET", "WATCHDOG_PID", "WATCHDOG_USEC"])
        assert.equal(process.env[key], undefined, key);
      checked = true;
    }
    return next(specifier, context);
  },
});
assert.equal(process.env["WEB_PI_RUNTIME"], "fake");
await import("@/server");
assert.ok(checked);
// Bypass project bash sanitisation, like an extension launching its own tool.
run(process.execPath, ["-e", notify, "--", "STOPPING=1"]);
if (!process.exitCode) process.kill(process.pid, process.argv[2] ?? "SIGTERM");
