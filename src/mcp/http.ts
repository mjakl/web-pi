import type { HttpBindings, Http2Bindings } from "@hono/node-server";
import { readRequestBody } from "@modelcontextprotocol/sdk/server/requestBody.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { WorkspaceConnection } from "@core/workspace/connection";
import type { VoiceReads } from "@core/voice";
import { voiceTools } from "./tools.ts";

export function mcpHandler(
  workspace: WorkspaceConnection,
  reads: VoiceReads,
  options: { port: number; publicOrigin?: string; version: string },
) {
  const local = `127.0.0.1:${String(options.port)}`;
  const external = options.publicOrigin && new URL(options.publicOrigin).host;
  return async (
    request: Request,
    { outgoing }: HttpBindings | Http2Bindings,
  ): Promise<Response> => {
    // The tunnel preserves Host. Never trust arbitrary Host, Forwarded headers,
    // or an Origin that belongs to the other entry point (DNS rebinding/CSRF).
    const host = request.headers.get("host");
    const origin = request.headers.get("origin");
    const expected =
      host === local
        ? `http://${local}`
        : host === external
          ? options.publicOrigin
          : undefined;
    if (!expected || (origin !== null && origin !== expected))
      return new Response(null, { status: 403 });
    const path = new URL(request.url).pathname;
    if (path !== "/mcp" && path !== "/")
      return new Response(null, { status: 404 });
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    // A single call per request. In particular do not dispatch a task-augmented
    // write and then fail when the SDK expects a task result from it.
    let parsedBody: unknown;
    try {
      const body = await readRequestBody(request, 64 * 1024);
      if (body.tooLarge) return new Response(null, { status: 413 });
      parsedBody = JSON.parse(body.text);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (
      !parsedBody ||
      typeof parsedBody !== "object" ||
      Array.isArray(parsedBody) ||
      ("params" in parsedBody &&
        parsedBody.params &&
        typeof parsedBody.params === "object" &&
        "task" in parsedBody.params)
    )
      return new Response(null, { status: 400 });
    // Stateless Streamable HTTP: a JSON reply to each request, no GET stream,
    // session cookie, resumable transport or persistent per-client resources.
    const server = voiceTools(
      workspace,
      {
        seen: (session) => reads.seen(session),
        mark(session, ids) {
          // A dropped request that never finished writing its response must not
          // consume unread entries. A failed save leaves them unread for retry.
          outgoing.once("finish", () => {
            if (outgoing.statusCode !== 200) return;
            try {
              reads.mark(session, ids);
            } catch {
              process.stderr.write(
                "web-pi MCP: could not save voice read markers\n",
              );
            }
          });
        },
      },
      options.version,
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request, { parsedBody });
      response.headers.set("Cache-Control", "no-store");
      return response;
    } finally {
      await server.close();
    }
  };
}
