import { pathKey } from "@core/path-access";
import type { ProjectResolver } from "@core/ports";
import {
  plainProject,
  type ProjectInfo,
  projectIdentity,
  rememberProjects,
  removedProject,
} from "@core/workspaces";
import {
  migrateWebState,
  readWebState,
  webStatePath,
  writeWebState,
} from "@adapters/fs/web-state";
import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

// Which repository a session's working folder belongs to. Sessions of the
// worktrees of one checkout group together under the repository, and sessions
// whose folder is gone stay grouped through the map pi-web leaves behind.

const run = promisify(execFile);
const GIT_CONCURRENCY = 4;
const CACHE_MS = 60_000;
const PROJECTS_FILE = "worktree-projects.json";

/** Never a shell, always the C locale: git output is parsed, not read. */
function git(cwd: string, args: string[]): Promise<string> {
  return run("git", ["-C", cwd, ...args], {
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, LC_ALL: "C" },
  }).then((result) => result.stdout.trim());
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function parseProjects(value: unknown): Record<string, string> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !Object.values(value).every((root) => typeof root === "string")
  ) {
    throw new Error("Invalid project map");
  }
  return value as Record<string, string>;
}

function knownProjects(agentDir: string): Record<string, string> {
  return (
    readWebState(webStatePath(agentDir, PROJECTS_FILE), parseProjects) ?? {}
  );
}

/**
 * Git forgets a worktree the moment it is removed, so the folders it reports
 * are written down. Private and atomic: the reader also edits this directory
 * by hand, and a half-written map would silently ungroup every session.
 */
function remember(agentDir: string, mappings: Map<string, string>): void {
  if (!mappings.size) return;
  try {
    // Merge against the latest file after all asynchronous probes finish.
    const { next, changed } = rememberProjects(
      knownProjects(agentDir),
      mappings,
    );
    if (!changed) return;
    writeWebState(webStatePath(agentDir, PROJECTS_FILE), next);
  } catch {
    // Grouping is a convenience; a read-only agent directory must not break
    // resolving a folder.
  }
}

function resolveReal(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

export function createPiProjectResolver(options: {
  agentDir: string;
}): ProjectResolver {
  migrateWebState(
    options.agentDir,
    "web-worktree-projects.json",
    PROJECTS_FILE,
    parseProjects,
  );
  const cache = new Map<string, { at: number; project: ProjectInfo }>();
  // Completed observations survive availability eviction. Keep their order
  // across batch flushes while older probes can still finish through aliases.
  const staged = new Map<string, string>();
  const latest = new Map<string, { order: number; project: ProjectInfo }>();
  let sequence = 0;

  // Cold requests and stale-while-revalidate share both the work and the
  // resolver's subprocess budget. A queued folder already counts as pending.
  const pending = new Map<string, Promise<ProjectInfo>>();
  const waiting: (() => void)[] = [];
  let active = 0;

  function lookAndCache(cwd: string) {
    const existing = pending.get(cwd);
    if (existing) return existing;
    const order = ++sequence;
    const work = look(cwd).then((result) => {
      let winner = { order, project: result.project };
      // A deletion seen during the lookup invalidates its result too.
      if (pending.get(cwd) === work) {
        pending.delete(cwd);
        // Either spelling may have newer evidence. Choose before publishing
        // so both paths inherit the same identity and observation order.
        const paths = [pathKey(cwd), pathKey(result.real)];
        for (const path of paths) {
          const seen = latest.get(path);
          if (seen && seen.order > winner.order) winner = seen;
        }
        if (winner.project.isTopLevel) {
          for (const path of paths) {
            if (latest.get(path) === winner) continue;
            latest.set(path, winner);
            staged.set(path, winner.project.root);
          }
        }
        cache.set(cwd, { at: Date.now(), project: winner.project });
      }
      if (!pending.size) latest.clear();
      return winner.project;
    });
    pending.set(cwd, work);
    return work;
  }

  async function look(cwd: string) {
    if (active >= GIT_CONCURRENCY)
      await new Promise<void>((resume) => waiting.push(resume));
    else active += 1;
    try {
      const paths = await git(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
        "--git-dir",
        "--is-bare-repository",
        "--show-prefix",
        "--revs-only",
        "--abbrev-ref",
        "HEAD",
      ]);
      const [commonDir, gitDir, bare, prefix = "", head] = paths.split("\n");
      if (!commonDir || !gitDir) throw new Error("not a git folder");
      // A checkout of a bare repository is itself non-bare. Ask Git at
      // the common dir rather than guessing from its name.
      const isBare =
        bare === "true" ||
        (gitDir !== commonDir &&
          (await git(commonDir, ["rev-parse", "--is-bare-repository"])) ===
            "true");
      const root = await resolveReal(isBare ? commonDir : dirname(commonDir));
      const real = await resolveReal(cwd);
      // --revs-only omits an unborn HEAD. Only that case needs a second
      // command to recover the branch name. Detached HEAD prints "HEAD".
      const branch =
        bare === "true"
          ? null
          : (head ??
            (await git(cwd, [
              "symbolic-ref",
              "--quiet",
              "--short",
              "HEAD",
            ]).catch(() => null)));
      const project = projectIdentity({
        cwd: real,
        root,
        prefix,
        gitDir,
        commonDir,
        bare: isBare,
        branch: branch === "HEAD" ? null : branch,
      });
      return { project, real };
    } catch {
      return { project: plainProject(cwd), real: cwd };
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  }

  async function refresh(cwds: string[], projects?: Map<string, ProjectInfo>) {
    if (!cwds.length) return;
    await Promise.all(
      cwds.map(async (cwd) => {
        const project = await lookAndCache(cwd);
        projects?.set(cwd, project);
      }),
    );
    remember(options.agentDir, staged);
    staged.clear();
  }

  // Availability always precedes cached identity. A branch switch can show
  // one render late; a removed worktree must be disabled immediately.
  async function resolveAll(cwds: readonly string[]) {
    const projects = new Map<string, ProjectInfo>();
    let known: Record<string, string> | undefined;
    const cold: string[] = [],
      stale: string[] = [];
    const present = await Promise.all(cwds.map(isDirectory));
    for (const [index, cwd] of cwds.entries()) {
      if (!present[index]) {
        cache.delete(cwd);
        pending.delete(cwd);
        known ??= {
          ...knownProjects(options.agentDir),
          ...Object.fromEntries(staged),
        };
        projects.set(cwd, removedProject(cwd, known));
        continue;
      }
      const hit = cache.get(cwd);
      if (!hit) cold.push(cwd);
      else {
        projects.set(cwd, hit.project);
        if (Date.now() - hit.at >= CACHE_MS) stale.push(cwd);
      }
    }
    const ready = refresh(cold, projects);
    if (stale.length) void refresh(stale);
    await ready;
    return projects;
  }

  return {
    resolveAll,
    async resolve(cwd) {
      return (await resolveAll([cwd])).get(cwd) ?? plainProject(cwd);
    },
    available: isDirectory,
  };
}
