import {
  projectIdentity,
  rememberProjects,
  removedProject,
  shortPath,
} from "@core/workspaces";
import { describe, expect, it } from "vitest";

describe("project identity", () => {
  const base = {
    cwd: "/repo",
    root: "/repo",
    prefix: "",
    gitDir: "/repo/.git",
    commonDir: "/repo/.git",
    bare: false,
    branch: "main",
  };

  it("treats the main checkout as top level but not a worktree", () => {
    expect(projectIdentity(base)).toEqual({
      root: "/repo",
      branch: "main",
      isWorktree: false,
      isTopLevel: true,
    });
  });

  it("calls a linked worktree one: its gitdir is its own", () => {
    expect(
      projectIdentity({
        ...base,
        cwd: "/repo/wt",
        gitDir: "/repo/.git/worktrees/wt",
        branch: "feature",
      }),
    ).toEqual({
      root: "/repo",
      branch: "feature",
      isWorktree: true,
      isTopLevel: true,
    });
  });

  it("gives a subdirectory its own identity", () => {
    // The agent only ever sees that subtree, so its sessions are not the
    // repository's.
    expect(
      projectIdentity({ ...base, cwd: "/repo/src", prefix: "src/" }),
    ).toEqual({
      root: "/repo/src",
      branch: "main",
      isWorktree: false,
      isTopLevel: false,
    });
  });

  it("reports a bare directory branchless", () => {
    expect(
      projectIdentity({
        cwd: "/repo.git",
        root: "/repo.git",
        prefix: "",
        gitDir: "/repo.git",
        commonDir: "/repo.git",
        bare: true,
        branch: "main",
      }),
    ).toEqual({
      root: "/repo.git",
      branch: null,
      isWorktree: false,
      isTopLevel: true,
    });
  });
});

describe("the remembered project map", () => {
  it("places a deleted worktree under the repository it belonged to", () => {
    expect(removedProject("/repo/wt", { "/repo/wt": "/repo" })).toEqual({
      available: false,
      root: "/repo",
      branch: null,
      isWorktree: true,
      isTopLevel: true,
    });
  });

  it("leaves an unknown folder standalone rather than guessing", () => {
    expect(removedProject("/repo/wt", {})).toEqual({
      available: false,
      root: "/repo/wt",
      branch: null,
      isWorktree: false,
      isTopLevel: false,
    });
  });

  it("reports nothing changed when every folder is already recorded", () => {
    const known = { "/repo": "/repo", "/repo/wt": "/repo" };
    expect(rememberProjects(known, Object.entries(known))).toEqual({
      next: known,
      changed: false,
    });
  });

  it("adds folders and normalises the key", () => {
    const { next, changed } = rememberProjects({}, [["/repo/wt/", "/repo"]]);
    expect(changed).toBe(true);
    expect(next).toEqual({ "/repo/wt": "/repo" });
  });
});

describe("shortPath", () => {
  it("writes the home folder as a tilde, and leaves everything else", () => {
    expect(shortPath("/home/me/code/app", "/home/me")).toBe("~/code/app");
    expect(shortPath("/home/me", "/home/me")).toBe("~");
    expect(shortPath("/srv/app", "/home/me")).toBe("/srv/app");
    // A sibling folder that merely starts with the same characters is not in it.
    expect(shortPath("/home/meade/app", "/home/me")).toBe("/home/meade/app");
    expect(shortPath("/home/me/app")).toBe("/home/me/app");
  });
});
