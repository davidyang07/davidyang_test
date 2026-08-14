import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import type { ChangedFile, ChangedFileStatus } from "./types.js";

export type GitErrorCode =
  | "git-missing"
  | "not-a-repository"
  | "invalid-base-ref"
  | "git-failed";

export class GitError extends Error {
  readonly code: GitErrorCode;

  constructor(code: GitErrorCode, message: string) {
    super(message);
    this.name = "GitError";
    this.code = code;
  }
}

/** Branches tried, in order, when the caller does not supply a base ref. */
const FALLBACK_BASE_REFS = ["origin/HEAD", "main", "master"];

/** File name lists stay small, but a very large repository can still exceed the 1 MB default. */
const MAX_GIT_OUTPUT_BYTES = 32 * 1024 * 1024;

type GitResult =
  | { ok: true; stdout: string }
  | { ok: false; stderr: string };

/**
 * Runs git with an argument vector — never a shell string — so repository
 * paths and refs cannot be reinterpreted as shell syntax.
 */
function runGit(cwd: string, args: string[]): GitResult {
  try {
    const stdout = execFileSync("git", ["--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT") {
      // cwd is checked before any git call, so ENOENT here means the binary is missing.
      throw new GitError("git-missing", "Could not run git: no 'git' executable found on PATH.");
    }
    return { ok: false, stderr: (failure.stderr ?? failure.message ?? "").trim() };
  }
}

/**
 * Verifies the path is inside a Git working tree and returns the working tree
 * root. All later commands run from the root so that `git status` paths (which
 * are relative to the current directory) match `git diff` paths (which are
 * always relative to the root).
 */
function repositoryRoot(repositoryPath: string): string {
  if (!existsSync(repositoryPath)) {
    throw new GitError("not-a-repository", `Repository path does not exist: ${repositoryPath}`);
  }
  if (!statSync(repositoryPath).isDirectory()) {
    throw new GitError("not-a-repository", `Repository path is not a directory: ${repositoryPath}`);
  }

  const result = runGit(repositoryPath, ["rev-parse", "--show-toplevel"]);
  if (!result.ok) {
    throw new GitError(
      "not-a-repository",
      `Not a Git working tree: ${repositoryPath}${result.stderr ? ` (git: ${result.stderr})` : ""}`,
    );
  }

  const root = result.stdout.trim();
  if (!root) {
    // A bare repository has no working tree to inspect.
    throw new GitError("not-a-repository", `Not a Git working tree: ${repositoryPath}`);
  }
  return root;
}

function commitExists(root: string, ref: string): boolean {
  return runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok;
}

/**
 * Resolves the revision that changes are compared against.
 *
 * An explicit base ref is never guessed around: if it does not resolve to a
 * commit, that is an error. Without one, the trunk is looked up rather than
 * assumed to be "main" — repositories still use "master", and a fork's default
 * branch is whatever `origin/HEAD` points at.
 *
 * Returns null when there is no usable base (a repository with no commits, or
 * one whose trunk is named something else entirely). Callers then report only
 * working-tree changes, which is still accurate.
 */
function resolveBaseRefFromRoot(root: string, baseRef?: string): string | null {
  if (baseRef !== undefined) {
    const ref = baseRef.trim();
    if (!ref) {
      throw new GitError("invalid-base-ref", "Base ref is empty.");
    }
    if (ref.startsWith("-")) {
      throw new GitError("invalid-base-ref", `Base ref may not start with '-': ${baseRef}`);
    }
    if (!commitExists(root, ref)) {
      throw new GitError(
        "invalid-base-ref",
        `Base ref not found in repository: ${ref}. Pass an existing branch, tag, or commit.`,
      );
    }
    return ref;
  }

  if (!commitExists(root, "HEAD")) {
    return null; // Unborn HEAD: nothing has been committed yet.
  }
  return FALLBACK_BASE_REFS.find((candidate) => commitExists(root, candidate)) ?? null;
}

/** What git could tell us about a repository, before any presentation concerns. */
export type GitInspection = {
  /** Working-tree root, which may be above the path the caller asked about. */
  root: string;
  /** Resolved base revision, or null when no trunk could be identified. */
  baseRef: string | null;
  changedFiles: ChangedFile[];
};

/**
 * Inspects a repository once, returning the resolved root and base ref
 * alongside the changes.
 *
 * The root and base ref are part of the result rather than internal details:
 * a review compared against nothing (base ref null) reports very different
 * changes from one compared against a trunk, and the caller has to be able to
 * say which happened.
 */
export function inspectChanges(repositoryPath: string, baseRef?: string): GitInspection {
  const root = repositoryRoot(repositoryPath);
  const base = resolveBaseRefFromRoot(root, baseRef);

  const files = new Map<string, ChangedFile>();
  // Committed changes describe the branch as a whole, so they win over the
  // working-tree view of the same path; the working tree only contributes
  // paths the committed diff does not already mention.
  for (const file of base === null ? [] : committedChanges(root, base)) {
    files.set(file.path, file);
  }
  for (const file of workingTreeChanges(root)) {
    if (!files.has(file.path)) {
      files.set(file.path, file);
    }
  }

  const changedFiles = [...files.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return { root, baseRef: base, changedFiles };
}

/** Changes between the merge base of `base` and HEAD, and HEAD. */
function committedChanges(root: string, base: string): ChangedFile[] {
  const result = runGit(root, [
    "diff",
    "--name-status",
    "--find-renames",
    "-z",
    `${base}...HEAD`,
    "--", // no path filter; also stops git treating the revision as a file name
  ]);
  if (!result.ok) {
    throw new GitError("git-failed", `Could not diff ${base}...HEAD: ${result.stderr}`);
  }
  return parseNameStatus(result.stdout);
}

/**
 * `git diff --name-status -z` emits NUL-separated fields, not lines:
 *   `M<NUL>path<NUL>` and `R100<NUL>old path<NUL>new path<NUL>`
 * Old path first for renames — the opposite of `git status -z` (see below).
 */
function parseNameStatus(output: string): ChangedFile[] {
  const fields = output.split("\0").filter((field) => field !== "");
  const files: ChangedFile[] = [];

  for (let index = 0; index < fields.length; ) {
    const code = fields[index++];
    const letter = code[0];

    if (letter === "R" || letter === "C") {
      const previousPath = fields[index++];
      const path = fields[index++];
      if (previousPath === undefined || path === undefined) {
        throw new GitError("git-failed", `Truncated git diff record for status '${code}'.`);
      }
      // A copy leaves the original in place, so only the new path is a change.
      files.push(
        letter === "R" ? { path, status: "renamed", previousPath } : { path, status: "added" },
      );
      continue;
    }

    const path = fields[index++];
    if (path === undefined) {
      throw new GitError("git-failed", `Truncated git diff record for status '${code}'.`);
    }
    files.push({ path, status: diffStatus(letter) });
  }

  return files;
}

function diffStatus(letter: string): ChangedFileStatus {
  switch (letter) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "M":
    case "T": // type change (e.g. file replaced by a symlink)
    case "U": // unmerged, mid-conflict
      return "modified";
    default:
      throw new GitError("git-failed", `Unrecognized git diff status code: '${letter}'.`);
  }
}

/** Staged, unstaged, and untracked changes in the working tree. */
function workingTreeChanges(root: string): ChangedFile[] {
  const result = runGit(root, [
    // Pinned so the result does not depend on the user's config, matching the
    // explicit --find-renames used for the committed diff.
    "-c",
    "status.renames=true",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all", // list files, not just the directories containing them
  ]);
  if (!result.ok) {
    throw new GitError("git-failed", `Could not read repository status: ${result.stderr}`);
  }
  return parseStatus(result.stdout);
}

/**
 * `git status --porcelain=v1 -z` emits one NUL-terminated record per entry:
 *   `XY path` where X is the index status and Y the working-tree status.
 * A rename adds a second record holding the *original* path — the new path
 * comes first here, the reverse of `git diff -z`.
 *
 * -z also disables the backslash-quoting `git status` otherwise applies to
 * paths containing spaces or non-ASCII characters, so paths arrive verbatim.
 */
function parseStatus(output: string): ChangedFile[] {
  const records = output.split("\0");
  const files: ChangedFile[] = [];

  for (let index = 0; index < records.length; ) {
    const record = records[index++];
    if (record === "") {
      continue; // trailing NUL
    }

    const indexStatus = record[0];
    const worktreeStatus = record[1];
    const path = record.slice(3);

    if (indexStatus === "?") {
      files.push({ path, status: "untracked" });
      continue;
    }
    if (indexStatus === "!") {
      continue; // ignored; only present if --ignored is requested
    }

    if (indexStatus === "R" || indexStatus === "C") {
      const previousPath = records[index++];
      if (previousPath === undefined) {
        throw new GitError("git-failed", `Truncated git status record: '${record}'.`);
      }
      files.push(
        indexStatus === "R"
          ? { path, status: "renamed", previousPath }
          : { path, status: "added" },
      );
      continue;
    }

    // An unmodified index ("_M") means the working-tree column carries the change.
    const letter = indexStatus === " " ? worktreeStatus : indexStatus;
    files.push({ path, status: statusLetter(letter) });
  }

  return files;
}

function statusLetter(letter: string | undefined): ChangedFileStatus {
  switch (letter) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "M":
    case "T":
    case "U": // unmerged, mid-conflict
      return "modified";
    default:
      throw new GitError("git-failed", `Unrecognized git status code: '${letter}'.`);
  }
}
