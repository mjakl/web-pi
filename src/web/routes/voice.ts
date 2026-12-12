import { VoiceError, type VoiceEvent } from "@core/voice";
import { InspectionOnlySession } from "@core/workspace";
import type { RouteContext, WebApp } from "@web/routes/shared";
import type { Context } from "hono";

function sameOrigin(req: Request): boolean {
  const site = req.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin") return false;
  const url = new URL(req.url);
  const proto =
    req.headers.get("X-Forwarded-Proto")?.split(",")[0]?.trim() ??
    url.protocol.slice(0, -1);
  const host =
    req.headers.get("X-Forwarded-Host")?.split(",")[0]?.trim() ??
    req.headers.get("Host") ??
    url.host;
  return (
    (proto === "http" || proto === "https") &&
    req.headers.get("Origin") === `${proto}://${host}`
  );
}

function failure(c: Context, error: unknown): Response {
  if (error instanceof VoiceError)
    return c.json({ error: error.message }, error.status);
  if (error instanceof InspectionOnlySession)
    return c.json({ error: error.message }, 403);
  return c.json(
    { error: "Voice unavailable. Check the session and backend connection." },
    502,
  );
}

/** Count streamed bytes even when Content-Length lies or is missing. */
async function readInput(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  const invalid = new VoiceError("Invalid voice input.", 400);
  if (!reader) throw invalid;
  const bytes = new Uint8Array(32 * 1024);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new VoiceError("Voice input is too large.", 413);
      }
      bytes.set(value, size);
      size += value.length;
    }
    return JSON.parse(
      new TextDecoder().decode(bytes.subarray(0, size)),
    ) as unknown;
  } catch (error) {
    throw error instanceof VoiceError ? error : invalid;
  }
}

export function voiceRoutes(
  app: WebApp,
  { deps: { workspace } }: RouteContext,
): void {
  let pending = 0;
  app.use("/sessions/:id/voice/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("X-Web-Pi-Voice") !== "1" || !sameOrigin(c.req.raw))
      return c.json({ error: "Voice requires a same-origin request." }, 403);
    await next();
    return c.res;
  });

  app.post("/sessions/:id/voice/input", async (c) => {
    if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? ""))
      return c.json({ error: "Send voice input as JSON." }, 415);
    const token = c.req.header("X-Web-Pi-Voice-Token");
    if (!token || token.length > 128)
      return c.json({ error: "A valid voice token is required." }, 403);
    if (pending >= 8) return c.json({ error: "Too many voice requests." }, 429);
    pending++;
    try {
      await workspace.voiceInput(
        c.req.param("id"),
        token,
        await readInput(c.req.raw),
      );
      return c.body(null, 204);
    } catch (error) {
      return failure(c, error);
    } finally {
      pending--;
    }
  });

  app.post("/sessions/:id/voice", async (c) => {
    const call = new AbortController();
    const signal = AbortSignal.any([call.signal, c.req.raw.signal]);
    const encoder = new TextEncoder();
    const line = (event: VoiceEvent) =>
      encoder.encode(`${JSON.stringify(event)}\n`);
    let closed = false;
    let deliver!: (event: VoiceEvent | null) => void;
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          deliver = (event) => {
            if (closed) return;
            if (event === null || signal.aborted) {
              closed = true;
              if (controller.desiredSize !== null) controller.close();
              return;
            }
            const bytes = line(event);
            if ((controller.desiredSize ?? 0) < bytes.byteLength) {
              closed = true;
              controller.enqueue(
                line({ type: "error", message: "Voice playback fell behind." }),
              );
              controller.close();
              call.abort();
              return;
            }
            controller.enqueue(bytes);
          };
        },
        cancel() {
          closed = true;
          call.abort();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 512 * 1024 }),
    );
    signal.addEventListener(
      "abort",
      () => {
        deliver(null);
      },
      { once: true },
    );
    try {
      await workspace.subscribeVoice(c.req.param("id"), signal, deliver);
      c.header("Content-Type", "application/x-ndjson");
      c.header("X-Accel-Buffering", "no");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(body);
    } catch (error) {
      call.abort();
      return failure(c, error);
    }
  });
}
