import { createPiProjectResolver } from "@adapters/pi/projects";
import { type ChildProcess, execFile } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

// Real git in a temporary checkout: the identity rules only mean anything
// against the paths git actually prints.

const run = promisify(execFile);

let root: string;
let agentDir: string;
let repo: string;

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
}

// Pause after Git has identified the repository. Optionally wait for a
// sibling's last realpath too, so its lookup is cached before the next stat.
function holdRealpath(path: string, sibling?: string) {
  const blocked = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const waiting = new Set(sibling ? [path, sibling] : [path]);
  const original = vi.mocked(realpath).getMockImplementation();
  if (!original) throw new Error("Missing realpath");
  vi.mocked(realpath).mockImplementation(async (...args) => {
    const resolved = await original(...args);
    if (waiting.delete(String(args[0])) && !waiting.size)
      blocked.resolve(undefined);
    if (args[0] === path) await release.promise;
    return resolved;
  });
  return {
    blocked: blocked.promise,
    release() {
      vi.mocked(realpath).mockImplementation(original);
      release.resolve(undefined);
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "web-pi-projects-"));
  agentDir = join(root, "agent");
  repo = join(root, "repo");
  await run("git", ["init", "-b", "main", repo]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "first");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("project identity against a real checkout", () => {
  it("reports the checkout itself as the project root", async () => {
    const resolver = createPiProjectResolver({ agentDir });
    const project = await resolver.resolve(repo);
    expect(project.isTopLevel).toBe(true);
    expect(project.isWorktree).toBe(false);
    expect(project.branch).toBe("main");
    // The temporary directory may be a symlink (/tmp on macOS), so only the
    // basename is stable.
    expect(project.root.endsWith("/repo")).toBe(true);
  });

  it("answers an expired entry as it stands and refreshes it behind the reply", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const resolver = createPiProjectResolver({ agentDir });
      expect((await resolver.resolve(repo)).branch).toBe("main");
      await git(repo, "checkout", "-b", "feature");
      expect((await resolver.resolve(repo)).branch).toBe("main");
      vi.setSystemTime(Date.now() + 61_000);
      // The stale answer comes back at once; the next one is fresh.
      expect((await resolver.resolve(repo)).branch).toBe("main");
      await expect
        .poll(async () => (await resolver.resolve(repo)).branch)
        .toBe("feature");
    } finally {
      vi.useRealTimers();
    }
  });

  it("groups a linked worktree under the main checkout", async () => {
    const wt = join(root, "wt");
    await git(repo, "worktree", "add", "-b", "feature", wt);
    const resolver = createPiProjectResolver({ agentDir });
    const project = await resolver.resolve(wt);
    expect(project.isWorktree).toBe(true);
    expect(project.branch).toBe("feature");
    expect(project.root.endsWith("/repo")).toBe(true);
  });

  it("resolves bare repositories, their worktrees, detached and unborn branches in one batch", async () => {
    const bare = join(root, "archive.git"),
      linked = join(root, "linked"),
      detached = join(root, "detached"),
      unborn = join(root, "unborn");
    await git(root, "clone", "--bare", repo, bare);
    await git(bare, "worktree", "add", "-b", "topic", linked);
    await git(repo, "worktree", "add", "--detach", detached);
    await git(root, "init", "-b", "first", unborn);
    const resolver = createPiProjectResolver({ agentDir });
    const batch = await resolver.resolveAll([bare, linked, detached, unborn]);
    expect(batch.get(bare)).toMatchObject({
      root: await realpath(bare),
      branch: null,
      isWorktree: false,
    });
    expect(batch.get(linked)).toMatchObject({
      root: await realpath(bare),
      branch: "topic",
      isWorktree: true,
    });
    expect(batch.get(detached)).toMatchObject({
      root: await realpath(repo),
      branch: null,
      isWorktree: true,
    });
    expect(batch.get(unborn)?.branch).toBe("first");
    await rm(linked, { recursive: true });
    expect(await resolver.resolve(linked)).toMatchObject({
      available: false,
      root: await realpath(bare),
      isWorktree: true,
    });
    expect(
      (await createPiProjectResolver({ agentDir }).resolve(linked)).root,
    ).toBe(await realpath(bare));
  });

  it("shares cold Git work and the process limit across overlapping batches and refreshes", async () => {
    const resolver = createPiProjectResolver({ agentDir });
    const folders = Array.from({ length: 16 }, (_, i) =>
      join(repo, `sub-${String(i)}`),
    );
    await Promise.all(folders.map((path) => mkdir(path)));
    const spawn = channel("tracing:child_process.spawn:start");
    let count = 0,
      peak = 0,
      active = 0;
    function track(message: unknown) {
      const child = (message as { process: ChildProcess }).process;
      if (child.spawnargs[0] !== "git" || child.spawnargs[1] !== "-C") return;
      count += 1;
      active += 1;
      peak = Math.max(peak, active);
      child.once("exit", () => {
        active -= 1;
      });
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    spawn.subscribe(track);
    try {
      const first = folders.slice(0, 8);
      await Promise.all([
        resolver.resolveAll(first),
        resolver.resolveAll(first),
      ]);
      expect(count).toBe(first.length);
      await resolver.resolveAll(first);
      expect(count).toBe(first.length);
      await git(repo, "checkout", "-b", "next");
      vi.setSystemTime(Date.now() + 61_000);
      const [stale] = await Promise.all([
        resolver.resolveAll(folders),
        resolver.resolveAll(folders),
      ]);
      expect(stale.get(first[0] ?? "")?.branch).toBe("main");
      await expect
        .poll(async () =>
          [...(await resolver.resolveAll(folders)).values()].every(
            (p) => p.branch === "next",
          ),
        )
        .toBe(true);
      expect(count).toBe(first.length + folders.length);
      expect(peak).toBeLessThanOrEqual(4);
    } finally {
      spawn.unsubscribe(track);
      vi.useRealTimers();
    }
  });

  it("gives a subdirectory its own identity", async () => {
    // Sessions started in a subtree are not the repository's: the agent only
    // ever sees that subtree.
    const sub = join(repo, "src");
    await mkdir(sub);
    const project = await createPiProjectResolver({ agentDir }).resolve(sub);
    expect(project.isTopLevel).toBe(false);
    expect(project.root).toBe(sub);
  });

  it("treats a folder git knows nothing about as its own project", async () => {
    const plain = join(root, "notes");
    await mkdir(plain);
    const project = await createPiProjectResolver({ agentDir }).resolve(plain);
    expect(project).toEqual({
      root: plain,
      branch: null,
      isWorktree: false,
      isTopLevel: false,
    });
  });

  it("writes the folder-to-repository map privately and only once", async () => {
    const wt = join(root, "wt");
    await git(repo, "worktree", "add", "-b", "feature", wt);
    const resolver = createPiProjectResolver({ agentDir });
    await resolver.resolve(repo);
    await resolver.resolve(wt);
    const file = join(agentDir, "web-pi", "worktree-projects.json");
    const written: unknown = JSON.parse(await readFile(file, "utf8"));
    const canonicalRepo = await realpath(repo);
    expect(written).toMatchObject({
      [canonicalRepo]: canonicalRepo,
      [await realpath(wt)]: canonicalRepo,
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(agentDir, "web-pi"))).mode & 0o777).toBe(0o700);
    // A fixed old timestamp detects same-content rewrites without a sleep.
    await utimes(file, new Date(0), new Date(0));
    const before = await stat(file);
    // A fresh resolver runs Git again rather than answering from its cache.
    await createPiProjectResolver({ agentDir }).resolve(wt);
    const after = await stat(file);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
  });

  it.each(["alias", "canonical"])(
    "does not persist superseded %s mappings when an older batch finishes last",
    async (source) => {
      const resolver = createPiProjectResolver({ agentDir });
      const wt = join(root, "wt"),
        alias = join(root, "alias"),
        slow = join(repo, "slow"),
        next = join(root, "next");
      await mkdir(slow);
      await git(root, "clone", repo, next);
      await git(repo, "worktree", "add", "-b", "first", wt);
      await symlink(wt, alias, "dir");
      const first = source === "alias" ? alias : wt;
      const hold = holdRealpath(slow, first);
      const older = resolver.resolveAll([first, slow]);
      try {
        await hold.blocked;
        expect((await resolver.resolve(first)).root).toBe(await realpath(repo));
        await rm(wt, { recursive: true });
        expect((await resolver.resolve(alias)).available).toBe(false);
        await git(next, "worktree", "add", "-b", "second", wt);
        expect((await resolver.resolve(alias)).root).toBe(await realpath(next));
      } finally {
        hold.release();
        await older;
      }
      await rm(wt, { recursive: true });
      const restarted = createPiProjectResolver({ agentDir });
      for (const path of [alias, join(await realpath(root), "wt")])
        expect((await restarted.resolve(path)).root).toBe(await realpath(next));
    },
  );

  it.each(["canonical", "normalized", "alias"] as const)(
    "rejects an older %s lookup after a newer mapping was flushed through the other path",
    async (source) => {
      const resolver = createPiProjectResolver({ agentDir });
      const wt = join(root, "wt"),
        alias = join(root, "alias"),
        next = join(root, "next");
      await git(root, "clone", repo, next);
      await git(repo, "worktree", "add", "-b", "first", wt);
      await symlink(wt, alias, "dir");
      const canonical = await realpath(wt);
      const first = { canonical, normalized: `${canonical}/.`, alias }[source];
      const second = source === "alias" ? canonical : alias;
      const hold = holdRealpath(first);
      const older = resolver.resolve(first);
      try {
        await hold.blocked;
        await rm(wt, { recursive: true });
        expect((await resolver.resolve(second)).available).toBe(false);
        await git(next, "worktree", "add", "-b", "second", wt);
        expect((await resolver.resolve(second)).root).toBe(
          await realpath(next),
        );
      } finally {
        hold.release();
        await older;
      }
      expect((await older).root).toBe(await realpath(next));
      expect((await resolver.resolve(first)).branch).toBe("second");
      await rm(wt, { recursive: true });
      const restarted = createPiProjectResolver({ agentDir });
      for (const path of [canonical, alias])
        expect((await restarted.resolve(path)).root).toBe(await realpath(next));
    },
  );

  it("keeps a completed observation when deletion precedes the batch write", async () => {
    const resolver = createPiProjectResolver({ agentDir });
    const wt = join(root, "wt"),
      slow = join(repo, "slow");
    await mkdir(slow);
    await git(repo, "worktree", "add", "-b", "topic", wt);
    const expected = await realpath(repo);
    const hold = holdRealpath(slow, wt);
    const batch = resolver.resolveAll([wt, slow]);
    try {
      await hold.blocked;
      expect((await resolver.resolve(wt)).root).toBe(expected);
      await rm(wt, { recursive: true });
      expect(await resolver.resolve(wt)).toMatchObject({
        available: false,
        root: expected,
      });
    } finally {
      hold.release();
      await batch;
    }
    expect(
      await createPiProjectResolver({ agentDir }).resolve(wt),
    ).toMatchObject({ available: false, root: expected });
  });

  it("keeps a deleted worktree grouped under the repository", async () => {
    const wt = join(root, "wt");
    await git(repo, "worktree", "add", "-b", "feature", wt);
    const resolver = createPiProjectResolver({ agentDir });
    await resolver.resolve(wt);
    await rm(wt, { recursive: true, force: true });
    expect(await resolver.available(wt)).toBe(false);
    const project = await createPiProjectResolver({ agentDir }).resolve(wt);
    expect(project.isWorktree).toBe(true);
    expect(project.root).toBe(await realpath(repo));
  });
});
