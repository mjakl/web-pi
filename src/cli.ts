import { parseArgs } from "node:util";
import { bundledPiVersion, webPiVersion } from "./pi-version.ts";

// The `web-pi` bin parses flags before loading the server module graph.

const HELP = `web-pi — a web interface for the Pi coding agent

Usage: web-pi [options]

  --host <name>      address to bind (default 127.0.0.1, or WEB_PI_HOST)
  --port <number>    port to listen on (default 30142; MCP 30144; or WEB_PI_PORT)
  --lan              bind 0.0.0.0; see the security note in the README
  --runtime <name>   "pi" (default) or "fake" for a scripted demo runtime
  --role <name>      standalone (default), web, backend, or mcp (127.0.0.1 only)
  --socket <path>    private backend Unix socket
  --help             show this text
  --version          show the web-pi and Pi versions

Environment: WEB_PI_HOST, WEB_PI_PORT, WEB_PI_RUNTIME, WEB_PI_DEFAULT_CWD,
WEB_PI_ROLE, WEB_PI_SOCKET, WEB_PI_MCP_ORIGIN, WEB_PI_SESSION_LINK_ORIGINS,
WEB_PI_NOTIFICATION_GRACE_PERIOD, PI_CODING_AGENT_DIR, HTTP_PROXY, HTTPS_PROXY,
NO_PROXY.
`;

export type CliOptions = {
  help: boolean;
  version: boolean;
  /** Flag values as environment overrides; loadConfig() validates them. */
  env: Record<string, string>;
};

export function parseOptions(argv: string[]): CliOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        host: { type: "string" },
        port: { type: "string" },
        lan: { type: "boolean" },
        runtime: { type: "string" },
        role: { type: "string" },
        socket: { type: "string" },
        help: { type: "boolean" },
        version: { type: "boolean" },
      },
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\nRun \`web-pi --help\` for the options.`, {
      cause: error,
    });
  }
  const env: Record<string, string> = {};
  // An explicit --host after --lan wins; both are rarely given together.
  if (values.lan === true) env["WEB_PI_HOST"] = "0.0.0.0";
  if (values.host !== undefined) env["WEB_PI_HOST"] = values.host;
  if (values.port !== undefined) env["WEB_PI_PORT"] = values.port;
  if (values.runtime !== undefined) env["WEB_PI_RUNTIME"] = values.runtime;
  if (values.role !== undefined) env["WEB_PI_ROLE"] = values.role;
  if (values.socket !== undefined) env["WEB_PI_SOCKET"] = values.socket;
  return {
    help: values.help === true,
    version: values.version === true,
    env,
  };
}

function versionLines(): string {
  return `web-pi ${webPiVersion()}\npi ${bundledPiVersion()}\n`;
}

export async function run(argv: string[]): Promise<void> {
  try {
    const options = parseOptions(argv);
    if (options.help) {
      process.stdout.write(HELP);
      return;
    }
    if (options.version) {
      process.stdout.write(versionLines());
      return;
    }
    Object.assign(process.env, options.env);
    // The server is a separate built entry point. Load it only after flags
    // reach the environment, and never for --help or --version.
    await import(new URL("./server.js", import.meta.url).href);
  } catch (error) {
    process.stderr.write(
      `web-pi: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
