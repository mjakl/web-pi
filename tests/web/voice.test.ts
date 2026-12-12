import { createDeps } from "@/container";
import { loadConfig } from "@/config";
import type { VoiceEvent } from "@core/voice";
import { createWebApp } from "@web/app";
import { expect, it, onTestFinished } from "vitest";

const headers = { "X-Web-Pi-Voice": "1", Origin: "http://localhost" };
const url = "/sessions/demo-report/voice";
function demo(
  env: NodeJS.ProcessEnv = { WEB_PI_VOICE: "1", OPENAI_API_KEY: "dummy-key" },
) {
  const { workspace, dispose } = createDeps(
    loadConfig({ ...env, WEB_PI_RUNTIME: "fake", WEB_PI_DEFAULT_CWD: "/repo" }),
  );
  onTestFinished(dispose);
  return createWebApp({ workspace, defaultCwd: "/repo", staticRoot: "static" });
}

it.each([
  {},
  { WEB_PI_VOICE: "true", OPENAI_API_KEY: "dummy-key" },
  { WEB_PI_VOICE: "1" },
  { OPENAI_API_KEY: "dummy-key" },
])("requires explicit opt-in and credentials: %o", async (env) => {
  const app = demo(env);
  const page = await (await app.request("/sessions/demo-report")).text();
  expect(page).toContain('id="dictation-button"');
  expect(page).not.toContain('id="voice-');
  const res = await app.request(url, { method: "POST", headers });
  expect(res.status).toBe(503);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.text()).toMatch(/WEB_PI_VOICE=1 and OPENAI_API_KEY/);
});

it("renders voice only on configured session composers, before and after runtime attachment", async () => {
  const app = demo();
  const checkSession = async () => {
    const page = await (await app.request("/sessions/demo-report")).text();
    expect(page).toContain('id="voice-button"');
    expect(page).toContain('id="voice-strip"');
    expect(page).toContain('id="voice-consent"');
    expect(page).not.toContain("dummy-key");
  };
  expect(await (await app.request("/new")).text()).not.toContain('id="voice-');
  await checkSession();
  const call = await app.request(url, { method: "POST", headers });
  expect(call.status).toBe(200);
  await call.body?.cancel();
  await checkSession();
});

it("requires the custom header and same origin on both endpoints, including behind TLS termination", async () => {
  const app = demo();
  const malformed = await app.request("/sessions/@/voice", {
    method: "POST",
    headers,
  });
  expect(malformed.status).toBe(404);
  expect(malformed.headers.get("Cache-Control")).toBe("no-store");
  expect(await malformed.json()).toEqual({ error: "Unknown voice session." });
  for (const path of [url, `${url}/input`]) {
    const invalid: HeadersInit[] = [
      { Origin: headers.Origin },
      { "X-Web-Pi-Voice": "1" },
      { ...headers, Origin: "null" },
      { ...headers, Origin: "https://other.invalid" },
      { ...headers, "Sec-Fetch-Site": "same-site" },
    ];
    for (const request of invalid) {
      const denied = await app.request(path, {
        method: "POST",
        headers: request,
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get("Cache-Control")).toBe("no-store");
    }
  }
  const res = await app.request(url, {
    method: "POST",
    headers: {
      ...headers,
      Origin: "https://public.example",
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "public.example",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  expect(res.status).toBe(200);
  await res.body?.cancel();
  const retry = await app.request(url, { method: "POST", headers });
  expect(retry.status).toBe(200);
  await retry.body?.cancel();
});

it("streams one line per event, validates bounded PCM and controls, and closes on end", async () => {
  const app = demo();
  const response = await app.request(url, { method: "POST", headers });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/x-ndjson");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing stream");
  const read = async () => {
    const line = new TextDecoder().decode((await reader.read()).value);
    expect(line).toMatch(/^.+\n$/);
    return JSON.parse(line) as VoiceEvent;
  };
  const ready = await read();
  if (ready.type !== "ready") throw new Error("Missing ready");
  expect(ready.token).not.toContain("dummy-key");
  expect(await read()).toEqual({ type: "listening" });
  const post = (body: unknown, token = ready.token, path = url) =>
    app.request(`${path}/input`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "X-Web-Pi-Voice-Token": token,
      },
      body: JSON.stringify(body),
    });
  const end = { type: "end" };
  expect((await post(end, "wrong")).status).toBe(403);
  expect(
    (await post(end, ready.token, "/sessions/demo-bugfix/voice")).status,
  ).toBe(403);
  expect((await post({ type: "audio", audio: "A".repeat(33000) })).status).toBe(
    413,
  );
  for (const body of [
    null,
    {},
    { type: "prompt", text: "arbitrary" },
    { type: "mute", muted: "true" },
    { type: "skip" },
    ...[
      "",
      "AQ==",
      "----",
      "AAA",
      "AAA\n",
      Buffer.alloc(24_002).toString("base64"),
    ].map((audio) => ({ type: "audio", audio })),
  ]) {
    expect((await post(body)).status).toBe(400);
  }
  const ok = await post({ type: "audio", audio: "/38=" });
  expect(ok.status).toBe(204);
  expect(ok.headers.get("Cache-Control")).toBe("no-store");
  expect(await read()).toEqual({ type: "hearing" });
  expect((await post({ type: "mute", muted: true })).status).toBe(204);
  expect(await read()).toEqual({ type: "listening" });
  expect((await post(end)).status).toBe(204);
  expect((await reader.read()).done).toBe(true);
  expect((await post(end)).status).toBe(403);
});
