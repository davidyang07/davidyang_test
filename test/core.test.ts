import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CapabilityError, reviewRepository } from "../src/core.js";
import { createReviewRepositoryHandler } from "../src/mcp-tool.js";

const temporaryDirectories: string[] = [];

function git(repository: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: repository, encoding: "utf8" });
}

/** A repository with one commit on `main`. */
function newRepository(): string {
  const repository = mkdtempSync(join(tmpdir(), "inspector-core-"));
  temporaryDirectories.push(repository);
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

describe("reviewRepository", () => {
  it("returns structured data, not a rendered report", async () => {
    const repository = newRepository();
    writeFileSync(join(repository, "new.txt"), "hello\n", "utf8");

    const result = await reviewRepository({ repositoryPath: repository }, { allowValidation: true });

    expect(result.baseRef).toBe("main");
    expect(result.changedFiles).toEqual([{ path: "new.txt", status: "untracked" }]);
    expect(result.validationResults).toEqual([]);
    // The resolved working-tree root, which git may report with a different
    // prefix than the caller's path on macOS/Windows temp directories.
    expect(typeof result.repositoryPath).toBe("string");
  });

  it("records a failing validation as a result rather than aborting the review", async () => {
    const repository = newRepository();

    const result = await reviewRepository(
      { repositoryPath: repository, validationCommands: ["exit 3"] },
      { allowValidation: true },
    );

    expect(result.validationResults).toHaveLength(1);
    expect(result.validationResults[0].status).toBe("failed");
    // The inspection still happened — that is the point of not aborting.
    expect(result.baseRef).toBe("main");
  });
});

describe("validation capability boundary", () => {
  it("refuses validation commands when the caller does not hold the capability", async () => {
    const repository = newRepository();

    await expect(
      reviewRepository(
        { repositoryPath: repository, validationCommands: ["echo nope"] },
        { allowValidation: false },
      ),
    ).rejects.toBeInstanceOf(CapabilityError);
  });

  it("refuses before running anything, so no side effect escapes", async () => {
    const repository = newRepository();
    const marker = join(repository, "executed.txt");

    await expect(
      reviewRepository(
        {
          repositoryPath: repository,
          // Deliberately shell-shaped: if this ever ran, the file would exist.
          validationCommands: [`echo pwned > "${marker}"`],
        },
        { allowValidation: false },
      ),
    ).rejects.toBeInstanceOf(CapabilityError);

    expect(existsSync(marker)).toBe(false);
  });

  it("still reviews normally when no commands are requested", async () => {
    const repository = newRepository();

    const result = await reviewRepository(
      { repositoryPath: repository },
      { allowValidation: false },
    );

    expect(result.validationResults).toEqual([]);
  });
});

describe("MCP adapter", () => {
  it("cannot reach validation even though the core supports it", async () => {
    const repository = newRepository();
    const marker = join(repository, "executed.txt");
    const handler = createReviewRepositoryHandler(repository);

    // The schema rejects a command field outright; this asserts the layer
    // behind it, in case a future edit widens the schema by accident.
    const result = await handler({
      validationCommands: [`echo pwned > "${marker}"`],
    } as never);

    expect(existsSync(marker)).toBe(false);
    expect(result.isError).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain("Review report");
  });

  it("passes the requested baseRef through to the review", async () => {
    const repository = newRepository();
    const handler = createReviewRepositoryHandler(repository);

    const rendered = await handler({ baseRef: "no-such-ref" });

    // Proves baseRef is actually forwarded: an ignored value would have
    // produced a successful report against the default trunk instead.
    expect(rendered.isError).toBe(true);
    expect(JSON.stringify(rendered.content)).toMatch(/Base ref not found/);
  });

  it("renders the same review the CLI would, through the shared renderer", async () => {
    const repository = newRepository();
    writeFileSync(join(repository, "new.txt"), "hello\n", "utf8");

    const handler = createReviewRepositoryHandler(repository);
    const rendered = await handler({});
    const text = (rendered.content as Array<{ text: string }>)[0].text;

    expect(text).toContain("`new.txt` (untracked)");
    expect(text).toContain("_No validation commands were run._");
  });
});
