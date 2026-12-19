import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { resolve } from "node:path";

export type Config = {
  host: string;
  port: number;
  role: "standalone" | "web" | "backend" | "mcp";
  mcpOrigin?: string;
  /** Public origins of this instance, shared with the browser. */
  sessionLinkOrigins?: string[];
  socketPath: string;
  /** Pi's agent directory (~/.pi/agent or PI_CODING_AGENT_DIR). */
  agentDir: string;
  defaultCwd: string;
  runtime: "pi" | "fake";
  staticRoot: string;
  notificationGracePeriodMs: number;
  /** Server-only credentials for recorded dictation; never sent to the browser. */
  openaiApiKey?: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const role = env["WEB_PI_ROLE"] ?? "standalone";
  if (
    role !== "standalone" &&
    role !== "web" &&
    role !== "backend" &&
    role !== "mcp"
  )
    throw new Error(
      'WEB_PI_ROLE must be "standalone", "web", "backend" or "mcp"',
    );
  const mcpOrigin = role === "mcp" ? env["WEB_PI_MCP_ORIGIN"] : undefined;
  if (
    mcpOrigin !== undefined &&
    (!mcpOrigin.startsWith("https://") ||
      URL.parse(mcpOrigin)?.origin !== mcpOrigin)
  )
    throw new Error(
      "WEB_PI_MCP_ORIGIN must be an HTTPS origin without a path or trailing slash",
    );
  const sessionLinkOrigins =
    role === "web" || role === "standalone"
      ? env["WEB_PI_SESSION_LINK_ORIGINS"]
          ?.split(",")
          .map((value) => value.trim())
      : undefined;
  for (const origin of sessionLinkOrigins ?? []) {
    if (
      !/^https?:\/\//.test(origin) ||
      origin.includes("*") ||
      URL.parse(origin)?.origin !== origin
    )
      throw new Error(
        "WEB_PI_SESSION_LINK_ORIGINS must list comma-separated canonical HTTP(S) origins without wildcards, paths or trailing slashes",
      );
  }
  const host = env["WEB_PI_HOST"] ?? "127.0.0.1";
  // listen() takes an empty host as every interface.
  if (host.trim() === "") throw new Error("WEB_PI_HOST must not be empty");
  if (role === "mcp" && host !== "127.0.0.1")
    throw new Error("MCP binds only to 127.0.0.1");
  const port = Number(env["WEB_PI_PORT"] ?? (role === "mcp" ? 30144 : 30142));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("WEB_PI_PORT must be a positive integer");
  }
  const runtime = env["WEB_PI_RUNTIME"] ?? "pi";
  if (runtime !== "pi" && runtime !== "fake") {
    throw new Error('WEB_PI_RUNTIME must be "pi" or "fake"');
  }
  const graceMinutes = env["WEB_PI_NOTIFICATION_GRACE_PERIOD"]?.trim() ?? "15";
  // Stay below Node's signed 32-bit timer limit: overflow would deliver immediately.
  if (!/^\d+$/.test(graceMinutes) || Number(graceMinutes) > 35791) {
    throw new Error(
      "WEB_PI_NOTIFICATION_GRACE_PERIOD must be a whole number of minutes from 0 to 35791",
    );
  }
  const socketPath =
    env["WEB_PI_SOCKET"] ??
    resolve(
      env["XDG_RUNTIME_DIR"] ?? `/run/user/${String(process.getuid?.())}`,
      "web-pi/backend.sock",
    );
  const openaiApiKey = role !== "mcp" && env["OPENAI_API_KEY"]?.trim();
  return {
    ...(openaiApiKey ? { openaiApiKey } : {}),
    notificationGracePeriodMs: Number(graceMinutes) * 60_000,
    role,
    mcpOrigin,
    sessionLinkOrigins,
    socketPath,
    host,
    port,
    agentDir: getAgentDir(),
    defaultCwd: env["WEB_PI_DEFAULT_CWD"] ?? homedir(),
    runtime,
    staticRoot: resolve(import.meta.dirname, "../static"),
  };
}
