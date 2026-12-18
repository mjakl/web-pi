import { createWebApp } from "@web/app";
import { serve } from "@hono/node-server";
import { homedir } from "node:os";
import type { Server } from "node:http";
import { loadConfig } from "./config.ts";
import { createDeps, createMcpHandler } from "./container.ts";
import { configureHttpDispatcher } from "./http.ts";
import { bundledPiVersion, webPiVersion } from "./pi-version.ts";
import {
  connectWorkspace,
  workspaceServer,
  VOICE_RPC_VERSION,
} from "./workspace-rpc.ts";
import { listenBackend } from "./backend-socket.ts";

export async function startServer(notifyReady: () => void): Promise<void> {
  const piVersion = bundledPiVersion();
  configureHttpDispatcher();
  const config = loadConfig();
  let dispose: () => Promise<void> = async () => {};
  let server: Server;

  function ready(): void {
    try {
      notifyReady();
    } catch {
      shutdown(1, "systemd readiness notification failed");
    }
  }

  if (config.role === "backend") {
    const local = createDeps(config);
    dispose = local.dispose;
    server = workspaceServer(local.workspace, {
      pi: piVersion,
      web: webPiVersion(),
      voice: VOICE_RPC_VERSION,
    });
    await listenBackend(server, config.socketPath);
    process.stdout.write(
      `web-pi backend ${webPiVersion()} listening on ${config.socketPath} (pi ${piVersion}, ${config.runtime} runtime, ${import.meta.dirname})\n`,
    );
    ready();
  } else if (config.role === "mcp") {
    const remote = connectWorkspace(config.socketPath);
    const backend = await remote.info();
    if (backend.voice !== VOICE_RPC_VERSION)
      throw new Error(
        `MCP requires voice RPC version ${String(VOICE_RPC_VERSION)} on the backend`,
      );
    const fetch = createMcpHandler(config, remote.workspace, webPiVersion());
    server = serve(
      {
        fetch,
        hostname: "127.0.0.1",
        port: config.port,
        overrideGlobalObjects: false,
      },
      () => {
        process.stdout.write(
          `web-pi MCP ${webPiVersion()} listening on http://127.0.0.1:${String(config.port)}/mcp (backend web-pi ${backend.web})\n`,
        );
        ready();
      },
    ) as Server;
  } else {
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(config.host)) {
      process.stderr.write(
        `Warning: web-pi is listening on ${config.host} without any authentication. Use it only on a trusted network or behind an external security layer.\n`,
      );
    }
    const remote =
      config.role === "web" ? connectWorkspace(config.socketPath) : undefined;
    const connection = remote ?? createDeps(config);
    if ("dispose" in connection) dispose = connection.dispose;
    const backend = remote
      ? await remote.info()
      : { pi: piVersion, web: webPiVersion() };
    const app = createWebApp({
      workspace: connection.workspace,
      staticRoot: config.staticRoot,
      defaultCwd: config.defaultCwd,
      home: homedir(),
    });
    server = serve(
      { fetch: app.fetch, hostname: config.host, port: config.port },
      (info) => {
        process.stdout.write(
          `web-pi ${webPiVersion()} listening on http://${info.address}:${String(info.port)} (pi ${backend.pi}, ${config.runtime} runtime)${remote ? `; backend web-pi ${backend.web}` : ""}\n`,
        );
        ready();
      },
    ) as Server;
  }

  function shutdown(code: number, reason: string): void {
    process.stderr.write(`web-pi ${config.role}: shutting down (${reason})\n`);
    void dispose();
    server.close();
    server.closeAllConnections();
    process.exitCode = code;
    setTimeout(() => process.exit(code), 2000).unref();
  }
  server.on("error", (error: NodeJS.ErrnoException) => {
    const reason =
      error.code === "EADDRINUSE" && config.role !== "backend"
        ? `port ${String(config.port)} is already in use`
        : `server error: ${error.code ?? "unknown"}`;
    shutdown(1, reason);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      shutdown(0, signal);
    });
}
