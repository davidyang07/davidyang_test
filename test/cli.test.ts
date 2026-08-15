/**
 * End-to-end CLI tests: the seam between argument parsing, core and rendering.
 *
 * These run the real entry point in a child process, so the exit-code contract
 * is verified as a caller (or CI) would observe it, not as an internal return
 * value.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
// Resolved from this file, not from the child's working directory: the CLI runs
// in a temporary directory that has no node_modules of its own.
const TSX = import.meta.resolve("tsx");
const temporaryDirectories: string[] = [];

function temporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function git(repository: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: repository, encoding: "utf8" });
}

/** A repository whose path deliberately contains a space. */
function newRepository(): string {
  const parent = temporaryDirectory("inspector-cli-");
  const repository = join(parent, "repo with space");
  execFileSync("git", ["init", "-q", "-b", "main", repository], { encoding: "utf8" });
  git(repository, "config", "user.email", "inspector@example.test");
  git(repository, "config", "user.name", "Inspector Test");
  git(repository, "config", "commit.gpgsign", "false");
  git(repository, "config", "core.autocrlf", "false");
  writeFileSync(join(repository, "tracked.txt"), "content\n", "utf8");
  git(repository, "add", "-A");
  git(repository, "commit", "-q", "-m", "initial");
  return repository;
}

function runCli(cwd: string, ...args: string[]) {
  // No shell: a shell would re-parse the arguments and split any repository
  // path containing a space, which is one of the things these tests check.
  const result = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

describe("inspector CLI", () => {
  it("exits 0 when a validation fails, and reports the failure in the report", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", repository, "--validate", "exit 3");

    // The exit-code contract: a failing validation is a result, not an
    // inspector failure. The starter aborted the whole run here.
    expect(result.status).toBe(0);

    const report = readFileSync(join(workspace, "review-report.md"), "utf8");
    expect(report).toContain("### FAILED: `exit 3`");
    expect(report).toContain("Validations: 1 (1 failed)");
  }, 60_000);

  it("handles a repository path containing a space", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", repository);

    expect(result.status).toBe(0);
    expect(readFileSync(join(workspace, "review-report.md"), "utf8")).toContain("# Review report");
  }, 60_000);

  it("writes real JSON with --format json and honours --out", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");
    writeFileSync(join(repository, "extra.txt"), "hi\n", "utf8");

    const result = runCli(
      workspace,
      "review",
      `--repo=${repository}`,
      "--format=json",
      "--out",
      "report.json",
    );

    expect(result.status).toBe(0);
    const parsed = JSON.parse(readFileSync(join(workspace, "report.json"), "utf8"));
    expect(parsed.baseRef).toBe("main");
    expect(parsed.changedFiles).toContainEqual({ path: "extra.txt", status: "untracked" });
  }, 60_000);

  it("exits 1 with an actionable message for a path that is not a repository", () => {
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", workspace);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Not a Git working tree/);
    // A usage/inspection error must not dump a stack trace at the developer.
    expect(result.stderr).not.toMatch(/ {4}at /);
  }, 60_000);

  it("rejects an unknown option instead of running with it ignored", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", repository, "--vaildate", "npm test");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unknown option: --vaildate/);
  }, 60_000);
});

describe("exit-code contract", () => {
  it("exits 2 with --fail-on-validation when a validation failed", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(
      workspace,
      "review",
      "--repo",
      repository,
      "--fail-on-validation",
      "--validate",
      "exit 3",
    );

    expect(result.status).toBe(2);
    // The report is still written: the inspection succeeded, only the check failed.
    expect(readFileSync(join(workspace, "review-report.md"), "utf8")).toContain("FAILED");
  }, 60_000);

  it("exits 0 with --fail-on-validation when every validation passed", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(
      workspace,
      "review",
      "--repo",
      repository,
      "--fail-on-validation",
      "--validate",
      "exit 0",
    );

    expect(result.status).toBe(0);
  }, 60_000);

  it("keeps 1 for an inspection failure even with --fail-on-validation", () => {
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", workspace, "--fail-on-validation");

    // 1 and 2 stay distinct: "the inspector broke" is not "your tests are red".
    expect(result.status).toBe(1);
  }, 60_000);

  it("rejects a value on the boolean flag", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");

    const result = runCli(workspace, "review", "--repo", repository, "--fail-on-validation=yes");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/does not take a value/);
  }, 60_000);
});

describe("--out is validated before any work is done", () => {
  /**
   * Validations can take minutes. Discovering an unusable --out only after they
   * finish throws that work away and reports a write error in place of their
   * result — and with --fail-on-validation it masks the exit code too.
   */
  it("rejects a missing output directory without running validations", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");
    const marker = join(workspace, "validation-ran.txt");

    const result = runCli(
      workspace,
      "review",
      "--repo",
      repository,
      "--out",
      "no/such/dir/report.md",
      "--validate",
      `node -e "require('fs').writeFileSync(process.argv[1],'ran')" ${JSON.stringify(marker)}`,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/directory does not exist/);
    // The point of the fix: the expensive step never started.
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  it("rejects an --out that is a directory", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");
    mkdirSync(join(workspace, "adir"));

    const result = runCli(workspace, "review", "--repo", repository, "--out", "adir");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/points at a directory/);
  }, 60_000);

  it("still writes to a valid path in an existing directory", () => {
    const repository = newRepository();
    const workspace = temporaryDirectory("inspector-out-");
    mkdirSync(join(workspace, "reports"));

    const result = runCli(workspace, "review", "--repo", repository, "--out", "reports/r.md");

    expect(result.status).toBe(0);
    expect(readFileSync(join(workspace, "reports", "r.md"), "utf8")).toContain("# Review report");
  }, 60_000);
});
