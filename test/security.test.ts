/**
 * Regression tests for the trust-boundary findings raised in independent review.
 *
 * Each test reproduces a defect that was demonstrated against the previous
 * revision, so a regression is a failing test rather than a silent reopening of
 * a security hole.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectChanges } from "../src/git.js";
import { createReviewRepositoryHandler } from "../src/mcp-tool.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "inspector-sec-"));
  temporaryDirectories.push(directory);
  return directory;
}

function git(repository: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: repository, encoding: "utf8" });
}

function newRepository(parent = temporaryDirectory(), name = "repo"): string {
  const repository = join(parent, name);
  mkdirSync(repository, { recursive: true });
  git(repository, "init", "-q", "-b", "main", ".");
  git(repository, "config", "user.email", "inspector@example.test");
  git(repository, "config", "user.name", "Inspector Test");
  git(repository, "config", "commit.gpgsign", "false");
  git(repository, "config", "core.autocrlf", "false");
  writeFileSync(join(repository, "tracked.txt"), "content\n", "utf8");
  git(repository, "add", "-A");
  git(repository, "commit", "-q", "-m", "initial");
  return repository;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

describe("specific Git configuration execution-vector mitigations", () => {
  /**
   * `core.fsmonitor` names a hook program that `git status` runs. It lives in
   * the inspected repository's own .git/config, so without hardening, merely
   * looking at a repository could run code from it. This test proves the
   * core.fsmonitor override specifically; it is not a claim that Git inspection
   * is a complete sandbox.
   */
  it("does not run a configured core.fsmonitor hook", () => {
    const repository = newRepository();
    const marker = join(repository, "FSMONITOR_RAN.txt");
    const helper = join(repository, "helper.cjs");
    writeFileSync(
      helper,
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nconsole.log("/");\n`,
      "utf8",
    );
    git(repository, "config", "core.fsmonitor", `node ${JSON.stringify(helper)}`);

    inspectChanges(repository);

    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a configured fsmonitor when reached over MCP", async () => {
    const repository = newRepository();
    const marker = join(repository, "FSMONITOR_RAN.txt");
    const helper = join(repository, "helper.cjs");
    writeFileSync(
      helper,
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nconsole.log("/");\n`,
      "utf8",
    );
    git(repository, "config", "core.fsmonitor", `node ${JSON.stringify(helper)}`);

    const result = await createReviewRepositoryHandler(repository)({});

    expect(result.isError).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a configured external diff driver", () => {
    const repository = newRepository();
    const marker = join(repository, "DIFF_RAN.txt");
    const helper = join(repository, "diff.cjs");
    writeFileSync(helper, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`, "utf8");
    git(repository, "config", "diff.external", `node ${JSON.stringify(helper)}`);
    writeFileSync(join(repository, "tracked.txt"), "changed\n", "utf8");

    inspectChanges(repository);

    expect(existsSync(marker)).toBe(false);
  });
});

describe("MCP repository-root confinement", () => {
  /**
   * git searches upward for a working tree. Pinning a subdirectory therefore
   * used to resolve to the whole parent repository: the lexical check passed,
   * and the parent's files and path were disclosed.
   */
  it("refuses when git discovery escapes upward out of the pinned root", async () => {
    const repository = newRepository();
    const subdirectory = join(repository, "nested", "deeper");
    mkdirSync(subdirectory, { recursive: true });

    const result = await createReviewRepositoryHandler(subdirectory)({});

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/outside the server's repository root/);
  });

  it("discloses nothing about the out-of-bounds repository's contents", async () => {
    const repository = newRepository();
    const subdirectory = join(repository, "nested");
    mkdirSync(subdirectory, { recursive: true });
    writeFileSync(join(repository, "secret-file-name.txt"), "x\n", "utf8");

    const result = await createReviewRepositoryHandler(subdirectory)({});
    const text = JSON.stringify(result.content);

    expect(result.isError).toBe(true);
    // The whole point of the bypass was that the parent's file list came back.
    // (The parent's *path* is a prefix of the pinned root here, so it is
    // implied by the pin itself and cannot be withheld in this topology.)
    expect(text).not.toContain("secret-file-name.txt");
    expect(text).not.toContain("tracked.txt");
    expect(text).not.toContain("Review report");
  });

  it("still allows a repository pinned at its own root", async () => {
    const repository = newRepository();

    const result = await createReviewRepositoryHandler(repository)({});

    expect(result.isError).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain("Review report");
  });

  it("allows a nested repository that is genuinely inside the pinned root", async () => {
    const workspace = temporaryDirectory();
    newRepository(workspace, "outer");
    const inner = newRepository(join(workspace, "outer"), "inner");
    writeFileSync(join(inner, "inner-only.txt"), "x\n", "utf8");

    const result = await createReviewRepositoryHandler(join(workspace, "outer"))({
      repoPath: "inner",
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain("inner-only.txt");
  });

  it("rejects an unrelated absolute path", async () => {
    const repository = newRepository();
    const elsewhere = temporaryDirectory();

    const result = await createReviewRepositoryHandler(repository)({ repoPath: elsewhere });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/must stay inside/);
  });
});

describe("inherited GIT_DIR and GIT_WORK_TREE overrides", () => {
  /**
   * GIT_DIR and GIT_WORK_TREE override repository discovery. If they leaked in
   * from the process environment, the repository named by path would not be the
   * repository inspected.
   */
  it("ignores GIT_DIR and GIT_WORK_TREE from the environment", () => {
    const target = newRepository();
    const decoy = newRepository();
    writeFileSync(join(target, "target-only.txt"), "x\n", "utf8");
    writeFileSync(join(decoy, "decoy-only.txt"), "x\n", "utf8");

    const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
    process.env.GIT_DIR = join(decoy, ".git");
    process.env.GIT_WORK_TREE = decoy;
    try {
      const paths = inspectChanges(target).changedFiles.map((file) => file.path);
      expect(paths).toContain("target-only.txt");
      expect(paths).not.toContain("decoy-only.txt");
    } finally {
      if (saved.dir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved.dir;
      if (saved.tree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = saved.tree;
    }
  });
});
