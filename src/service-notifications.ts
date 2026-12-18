import { execFileSync } from "node:child_process";

export const SERVICE_NOTIFICATION_ENV = [
  "NOTIFY_SOCKET",
  "WATCHDOG_PID",
  "WATCHDOG_USEC",
] as const;

/** Remove the service's notification channel before loading any SDK code. */
export function takeReadinessNotifier(): () => void {
  const socket = process.env["NOTIFY_SOCKET"];
  for (const key of SERVICE_NOTIFICATION_ENV)
    Reflect.deleteProperty(process.env, key);

  return () => {
    if (!socket) return;
    // The helper needs NotifyAccess=all. Restrict subsequent notifications to
    // the main process in the very same message that announces readiness.
    execFileSync(
      "/usr/bin/systemd-notify",
      ["--ready", `--pid=${String(process.pid)}`, "NOTIFYACCESS=main"],
      { env: { NOTIFY_SOCKET: socket }, timeout: 10_000, stdio: "ignore" },
    );
  };
}
