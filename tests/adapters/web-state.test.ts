import { createWebSettingsStore } from "@adapters/fs/web-settings";
import { createSessionActivityStore } from "@adapters/fs/session-activity";
import { createFakeWorld } from "@adapters/fake";
import { webSettingsPatch } from "@core/web-settings";
import { createWorkspace } from "@core/workspace";
import { createPiProjectResolver } from "@adapters/pi/projects";
import { createWebPushNotifier } from "@adapters/pi/web-push";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
function fixture() {
  const agentDir = mkdtempSync(join(tmpdir(), "web-pi-state-"));
  directories.push(agentDir);
  const notifier = createWebPushNotifier({ agentDir });
  const subscription = {
    endpoint: "https://push.example/one",
    keys: { p256dh: "p", auth: "a" },
  };
  notifier.subscribe(subscription);
  const key = notifier.publicKey();
  const oldPush = join(agentDir, "web-push.json");
  const push = join(agentDir, "web-pi", "push.json");
  renameSync(push, oldPush);
  const oldProjects = join(agentDir, "web-worktree-projects.json");
  const projects = join(agentDir, "web-pi", "worktree-projects.json");
  writeFileSync(oldProjects, JSON.stringify({ "/missing/worktree": "/repo" }));
  return { agentDir, key, subscription, oldPush, push, oldProjects, projects };
}
afterEach(() => {
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("unread activity persistence", () => {
  it("restores unread completions and read acknowledgments across server restarts", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "web-pi-unread-"));
    directories.push(agentDir);
    const activity = createSessionActivityStore(agentDir);
    expect(activity.load()).toEqual({});
    activity.save({ s1: "observed-completion" });
    const restarted = createWorkspace({
      ...createFakeWorld(),
      activity: createSessionActivityStore(agentDir),
    });
    expect(restarted.unreadActivity()).toEqual({ s1: "observed-completion" });
    restarted.acknowledgeActivity("s1", "observed-completion");
    expect(createSessionActivityStore(agentDir).load()).toEqual({});
    expect(statSync(join(agentDir, "web-pi", "unread.json")).mode & 0o777).toBe(
      0o600,
    );
    expect(statSync(join(agentDir, "web-pi")).mode & 0o777).toBe(0o700);
  });

  it.each([
    "[]",
    '{"s1":null}',
    '{"s1":""}',
    '{"../outside":"version"}',
    "broken JSON",
  ])(
    "refuses malformed persisted activity without resetting it: %s",
    (text) => {
      const agentDir = mkdtempSync(join(tmpdir(), "web-pi-unread-"));
      directories.push(agentDir);
      mkdirSync(join(agentDir, "web-pi"));
      const path = join(agentDir, "web-pi", "unread.json");
      writeFileSync(path, text);
      expect(() => createSessionActivityStore(agentDir).load()).toThrow(
        "Invalid web state",
      );
      expect(readFileSync(path, "utf8")).toBe(text);
    },
  );
});

describe("web state cutover", () => {
  it("preserves VAPID identity, every subscription and removed worktree mapping, then retires originals", async () => {
    const f = fixture();
    const before = readFileSync(f.oldPush, "utf8");
    const notifier = createWebPushNotifier({ agentDir: f.agentDir });
    const projects = createPiProjectResolver({ agentDir: f.agentDir });
    expect(notifier.publicKey()).toBe(f.key);
    expect(notifier.has(f.subscription)).toBe(true);
    expect(readFileSync(f.push, "utf8")).toBe(before);
    expect((await projects.resolve("/missing/worktree")).root).toBe("/repo");
    expect(existsSync(f.oldPush)).toBe(false);
    expect(existsSync(f.oldProjects)).toBe(false);
    expect(statSync(f.push).mode & 0o777).toBe(0o600);
    expect(statSync(f.projects).mode & 0o777).toBe(0o600);
  });

  it("resumes after destination preservation but before source retirement", () => {
    const f = fixture();
    writeFileSync(f.push, readFileSync(f.oldPush));
    writeFileSync(f.projects, readFileSync(f.oldProjects));
    expect(createWebPushNotifier({ agentDir: f.agentDir }).publicKey()).toBe(
      f.key,
    );
    createPiProjectResolver({ agentDir: f.agentDir });
    expect(existsSync(f.oldPush)).toBe(false);
    expect(existsSync(f.oldProjects)).toBe(false);
    expect(statSync(f.push).mode & 0o777).toBe(0o600);
  });

  it("preserves the source when the destination cannot be read", () => {
    const f = fixture();
    const before = readFileSync(f.oldPush, "utf8");
    mkdirSync(f.push);
    expect(() => createWebPushNotifier({ agentDir: f.agentDir })).toThrow(
      "Cannot read web state",
    );
    expect(readFileSync(f.oldPush, "utf8")).toBe(before);
    rmSync(f.push, { recursive: true });
    expect(createWebPushNotifier({ agentDir: f.agentDir }).publicKey()).toBe(
      f.key,
    );
  });

  it("preserves the source when writing the destination fails, then retries the cutover", () => {
    const f = fixture();
    const before = readFileSync(f.oldPush, "utf8");
    const directory = join(f.agentDir, "web-pi");
    // Reads still work; creating the atomic replacement file must fail.
    chmodSync(directory, 0o500);
    try {
      expect(() => createWebPushNotifier({ agentDir: f.agentDir })).toThrow(
        expect.objectContaining({
          code: "EACCES",
          syscall: "open",
        }),
      );
      expect(readFileSync(f.oldPush, "utf8")).toBe(before);
      expect(existsSync(f.push)).toBe(false);
    } finally {
      chmodSync(directory, 0o700);
    }
    const notifier = createWebPushNotifier({ agentDir: f.agentDir });
    expect(notifier.publicKey()).toBe(f.key);
    expect(notifier.has(f.subscription)).toBe(true);
    expect(existsSync(f.oldPush)).toBe(false);
  });

  it.each(["source", "destination"])(
    "refuses malformed %s without overwriting either copy",
    (side) => {
      const f = fixture();
      writeFileSync(f.push, readFileSync(f.oldPush));
      const broken = side === "source" ? f.oldPush : f.push;
      writeFileSync(broken, "not json");
      const source = readFileSync(f.oldPush, "utf8");
      const destination = readFileSync(f.push, "utf8");
      expect(() => createWebPushNotifier({ agentDir: f.agentDir })).toThrow(
        "Invalid web state",
      );
      expect(readFileSync(f.oldPush, "utf8")).toBe(source);
      expect(readFileSync(f.push, "utf8")).toBe(destination);
    },
  );

  it("refuses conflicting valid copies, including differing subscriptions under the same keys", () => {
    const f = fixture();
    const different = JSON.parse(readFileSync(f.oldPush, "utf8")) as {
      subscriptions: unknown[];
    };
    different.subscriptions = [];
    writeFileSync(f.push, JSON.stringify(different));
    expect(() => createWebPushNotifier({ agentDir: f.agentDir })).toThrow(
      "Conflicting web state",
    );
    expect(existsSync(f.oldPush)).toBe(true);
    writeFileSync(
      f.projects,
      JSON.stringify({ "/missing/worktree": "/other" }),
    );
    expect(() => createPiProjectResolver({ agentDir: f.agentDir })).toThrow(
      "Conflicting web state",
    );
    expect(existsSync(f.oldProjects)).toBe(true);
  });

  it("refuses a malformed mapping rather than silently discarding entries", () => {
    const f = fixture();
    writeFileSync(
      f.oldProjects,
      JSON.stringify({ "/valid": "/repo", "/invalid": 42 }),
    );
    expect(() => createPiProjectResolver({ agentDir: f.agentDir })).toThrow(
      "Invalid web state",
    );
    expect(existsSync(f.oldProjects)).toBe(true);
  });

  it("resets only web state after completed cutover, without resurrecting legacy files", () => {
    const f = fixture();
    const shared = ["settings.json", "auth.json", "models.json", "trust.json"];
    for (const file of shared)
      writeFileSync(join(f.agentDir, file), "untouched");
    createWebPushNotifier({ agentDir: f.agentDir });
    createPiProjectResolver({ agentDir: f.agentDir });
    createWebSettingsStore(f.agentDir).update({
      sound: false,
      theme: "dark",
      warnTokens: 1,
    });
    rmSync(join(f.agentDir, "web-pi"), { recursive: true });
    expect(createWebSettingsStore(f.agentDir).get()).toEqual({
      directoryFavorites: [null, null],
      systemPromptAddition: null,
      warnTokens: 100000,
      theme: "auto",
      sound: true,
    });
    const next = createWebPushNotifier({ agentDir: f.agentDir });
    expect(next.publicKey()).not.toBe(f.key);
    expect(next.has(f.subscription)).toBe(false);
    for (const file of shared)
      expect(readFileSync(join(f.agentDir, file), "utf8")).toBe("untouched");
  });
});

describe("shared settings storage", () => {
  it("reads pre-customization files and preserves exact prompt text, empty and reset across restarts", () => {
    const { agentDir } = fixture();
    writeFileSync(
      join(agentDir, "web-pi", "settings.json"),
      JSON.stringify({ theme: "light", sound: false, warnTokens: 42 }),
    );
    expect(
      createWebSettingsStore(agentDir).get().systemPromptAddition,
    ).toBeNull();
    for (const value of ["  Keep this.\n\nAnd this.  ", "", null]) {
      createWebSettingsStore(agentDir).update({ systemPromptAddition: value });
      expect(createWebSettingsStore(agentDir).get()).toEqual({
        theme: "light",
        sound: false,
        warnTokens: 42,
        directoryFavorites: [null, null],
        systemPromptAddition: value,
      });
    }
  });

  it("persists across adapters, merges independent edits, and writes privately", () => {
    const { agentDir } = fixture();
    const one = createWebSettingsStore(agentDir);
    const two = createWebSettingsStore(agentDir);
    expect(one.get()).toEqual({
      directoryFavorites: [null, null],
      systemPromptAddition: null,
      warnTokens: 100000,
      theme: "auto",
      sound: true,
    });
    one.update({ theme: "dark", directoryFavorites: [null, agentDir] });
    two.update({ sound: false });
    expect(one.get()).toEqual({
      directoryFavorites: [null, agentDir],
      systemPromptAddition: null,
      warnTokens: 100000,
      theme: "dark",
      sound: false,
    });
    expect(
      statSync(join(agentDir, "web-pi", "settings.json")).mode & 0o777,
    ).toBe(0o600);
  });

  it("rejects the whole invalid edit without changing persisted settings", () => {
    const { agentDir } = fixture();
    const store = createWebSettingsStore(agentDir);
    const saved = store.update({ theme: "light", sound: false });
    const path = join(agentDir, "web-pi", "settings.json");
    const before = readFileSync(path, "utf8");
    expect(() => store.update({ theme: "dark", warnTokens: 0 })).toThrow();
    for (const directoryFavorites of [
      [null],
      [null, null, null],
      [null, "relative"],
      [agentDir, `${agentDir}/`],
    ]) {
      expect(() => webSettingsPatch({ directoryFavorites })).toThrow();
    }
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(createWebSettingsStore(agentDir).get()).toEqual(saved);
  });
});
