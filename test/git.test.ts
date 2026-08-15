import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitError, inspectChanges } from "../src/git.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "inspector-git-"));
  temporaryDirectories.push(directory);
  return directory;
}

function git(repository: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8" });
}

function write(repository: string, relativePath: string, content: string): void {
  const file = join(repository, relativePath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

function commit(repository: string, message: string): void {
  git(repository, "add", "-A");
  git(repository, "commit", "-q", "-m", message);
}

/** A repository with one commit on `main` and no working-tree changes. */
function newRepository(defaultBranch = "main"): string {
  const repository = temporaryDirectory();
  git(repository, "init", "-q", "-b", defaultBranch, ".");
  git(repository, "config", "user.email", "inspector@example.test");
  git(repository, "config", "user.name", "Inspector Test");
  git(repository, "config", "commit.gpgsign", "false");
  git(repository, "config", "core.autocrlf", "false");
  write(repository, "keep me.txt", "original\n");
  write(repository, "old name.txt", "stable content\n");
  write(repository, "gone.txt", "doomed\n");
  write(repository, "docs/nested file.md", "untouched\n");
  commit(repository, "initial");
  return repository;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

describe("inspectChanges", () => {
  it("reports adds, modifications, deletions, renames and untracked files with spaces in their names", () => {
    const repository = newRepository();
    git(repository, "checkout", "-q", "-b", "feature");
    write(repository, "added file.txt", "new\n");
    write(repository, "keep me.txt", "edited\n");
    git(repository, "rm", "-q", "gone.txt");
    git(repository, "mv", "old name.txt", "new name.txt");
    commit(repository, "the change");
    write(repository, "untracked file.txt", "scratch\n");

    expect(inspectChanges(repository).changedFiles).toEqual([
      { path: "added file.txt", status: "added" },
      { path: "gone.txt", status: "deleted" },
      { path: "keep me.txt", status: "modified" },
      { path: "new name.txt", status: "renamed", previousPath: "old name.txt" },
      { path: "untracked file.txt", status: "untracked" },
    ]);
  });

  it("keeps paths verbatim for repeated whitespace and non-ASCII names", () => {
    // Without -z, git would render both of these quoted and escaped.
    const repository = newRepository();
    write(repository, "a  b  c .txt", "tricky\n");
    write(repository, "dir with spaces/dèep fïle.txt", "tricky\n");

    expect(inspectChanges(repository).changedFiles.map((file) => file.path)).toEqual([
      "a  b  c .txt",
      "dir with spaces/dèep fïle.txt",
    ]);
  });

  it("reports an uncommitted rename with the original path", () => {
    // `git status -z` lists the new path before the original — the reverse of
    // `git diff -z`. This fails loudly if the two parsers are confused.
    const repository = newRepository();
    git(repository, "mv", "old name.txt", "moved name.txt");

    expect(inspectChanges(repository).changedFiles).toEqual([
      { path: "moved name.txt", status: "renamed", previousPath: "old name.txt" },
    ]);
  });

  it("detects renames even when the repository disables rename detection", () => {
    const repository = newRepository();
    git(repository, "config", "diff.renames", "false");
    git(repository, "config", "status.renames", "false");
    git(repository, "mv", "old name.txt", "moved name.txt");

    expect(inspectChanges(repository).changedFiles).toEqual([
      { path: "moved name.txt", status: "renamed", previousPath: "old name.txt" },
    ]);
  });

  it("reports staged and unstaged working-tree changes", () => {
    const repository = newRepository();
    write(repository, "staged new.txt", "staged\n");
    git(repository, "add", "staged new.txt");
    write(repository, "keep me.txt", "edited but not staged\n");
    git(repository, "rm", "-q", "gone.txt");

    expect(inspectChanges(repository).changedFiles).toEqual([
      { path: "gone.txt", status: "deleted" },
      { path: "keep me.txt", status: "modified" },
      { path: "staged new.txt", status: "added" },
    ]);
  });

  it("prefers the committed status over the working-tree status for the same path", () => {
    const repository = newRepository();
    git(repository, "checkout", "-q", "-b", "feature");
    write(repository, "added file.txt", "new\n");
    commit(repository, "add a file");
    write(repository, "added file.txt", "new, then edited\n");

    // Relative to `main` the file is new, even though the working tree has since edited it.
    expect(inspectChanges(repository).changedFiles).toEqual([{ path: "added file.txt", status: "added" }]);
  });

  /**
   * These describe *net* change from where the branch started. Composing a
   * committed diff with a working-tree status could not express cancellation,
   * so a file added in a commit and then deleted on disk was reported as
   * "added" despite no longer existing anywhere.
   */
  describe("net change against the merge base", () => {
    it("omits a file that was committed then deleted in the working tree", () => {
      const repository = newRepository();
      git(repository, "checkout", "-q", "-b", "feature");
      write(repository, "transient.txt", "here\n");
      commit(repository, "add transient");
      rmSync(join(repository, "transient.txt"));

      expect(inspectChanges(repository).changedFiles).toEqual([]);
    });

    it("omits a committed modification that was restored to the base contents", () => {
      const repository = newRepository();
      git(repository, "checkout", "-q", "-b", "feature");
      write(repository, "keep me.txt", "changed\n");
      commit(repository, "modify");
      write(repository, "keep me.txt", "original\n");

      expect(inspectChanges(repository).changedFiles).toEqual([]);
    });

    it("reports a committed delete that was recreated with new contents as modified", () => {
      const repository = newRepository();
      git(repository, "checkout", "-q", "-b", "feature");
      git(repository, "rm", "-q", "keep me.txt");
      commit(repository, "delete");
      write(repository, "keep me.txt", "resurrected with different contents\n");

      expect(inspectChanges(repository).changedFiles).toEqual([
        { path: "keep me.txt", status: "modified" },
      ]);
    });

    it("omits a rename that was renamed back", () => {
      const repository = newRepository();
      git(repository, "checkout", "-q", "-b", "feature");
      git(repository, "mv", "old name.txt", "new name.txt");
      commit(repository, "rename");
      git(repository, "mv", "new name.txt", "old name.txt");

      expect(inspectChanges(repository).changedFiles).toEqual([]);
    });

    it("still reports a committed delete that stays deleted", () => {
      const repository = newRepository();
      git(repository, "checkout", "-q", "-b", "feature");
      git(repository, "rm", "-q", "gone.txt");
      commit(repository, "delete");

      expect(inspectChanges(repository).changedFiles).toEqual([
        { path: "gone.txt", status: "deleted" },
      ]);
    });
  });

  it("lists untracked files in a repository with no commits", () => {
    const repository = temporaryDirectory();
    git(repository, "init", "-q", "-b", "main", ".");
    write(repository, "first file.txt", "hello\n");

    expect(inspectChanges(repository).changedFiles).toEqual([{ path: "first file.txt", status: "untracked" }]);
  });

  it("inspects a repository whose trunk is called master", () => {
    const repository = newRepository("master");
    git(repository, "checkout", "-q", "-b", "feature");
    write(repository, "added file.txt", "new\n");
    commit(repository, "add a file");

    expect(inspectChanges(repository).changedFiles).toEqual([{ path: "added file.txt", status: "added" }]);
  });

  it("accepts a path inside the working tree and returns root-relative paths", () => {
    const repository = newRepository();
    write(repository, "docs/new note.md", "note\n");

    expect(inspectChanges(join(repository, "docs")).changedFiles).toEqual([
      { path: "docs/new note.md", status: "untracked" },
    ]);
  });

  it("fails with a useful error for a path that is not a Git working tree", () => {
    const directory = temporaryDirectory();

    expect(() => inspectChanges(directory)).toThrowError(
      expect.objectContaining({ code: "not-a-repository" }),
    );
    expect(() => inspectChanges(directory)).toThrowError(/Not a Git working tree/);
  });

  it("fails with a useful error for a path that does not exist", () => {
    const missing = join(temporaryDirectory(), "no such directory");

    expect(() => inspectChanges(missing)).toThrowError(/does not exist/);
  });

  it("fails with a useful error for an explicitly invalid base ref", () => {
    const repository = newRepository();

    expect(() => inspectChanges(repository, "no-such-branch")).toThrowError(
      expect.objectContaining({ code: "invalid-base-ref" }),
    );
    expect(() => inspectChanges(repository, "no-such-branch")).toThrowError(
      /Base ref not found in repository: no-such-branch/,
    );
  });

  it("does not treat a base ref as a git option", () => {
    const repository = newRepository();

    expect(() => inspectChanges(repository, "--all")).toThrowError(
      expect.objectContaining({ code: "invalid-base-ref" }),
    );
  });
});

describe("base ref resolution", () => {
  it("returns an explicit base ref that resolves to a commit", () => {
    const repository = newRepository();

    expect(inspectChanges(repository, "HEAD").baseRef).toBe("HEAD");
    expect(inspectChanges(repository, "main").baseRef).toBe("main");
  });

  it("falls back to main when no base ref is given", () => {
    expect(inspectChanges(newRepository()).baseRef).toBe("main");
  });

  it("falls back to master when the repository has no main", () => {
    expect(inspectChanges(newRepository("master")).baseRef).toBe("master");
  });

  it("prefers origin/HEAD over local trunk names", () => {
    const repository = newRepository();
    git(repository, "update-ref", "refs/remotes/origin/HEAD", "HEAD");

    expect(inspectChanges(repository).baseRef).toBe("origin/HEAD");
  });

  it("returns null when no trunk can be identified", () => {
    const repository = newRepository("trunk");

    expect(inspectChanges(repository).baseRef).toBeNull();
  });

  it("returns null for a repository with no commits", () => {
    const repository = temporaryDirectory();
    git(repository, "init", "-q", "-b", "main", ".");

    expect(inspectChanges(repository).baseRef).toBeNull();
  });

  it("reports changes against the working tree alone when there is no trunk", () => {
    const repository = newRepository("trunk");
    write(repository, "added file.txt", "new\n");

    expect(inspectChanges(repository).changedFiles).toEqual([{ path: "added file.txt", status: "untracked" }]);
  });

  it("throws GitError, not a raw child-process error, for an empty base ref", () => {
    const repository = newRepository();

    expect(() => inspectChanges(repository, "  ")).toThrowError(GitError);
  });
});
