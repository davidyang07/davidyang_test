/**
 * The MCP `review_repository` tool contract.
 *
 * Kept separate from `mcp-server.ts` (transport wiring only) so the input
 * schema, the trust-boundary checks, and the handler can be tested without
 * standing up a stdio server.
 */
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { reviewRepository } from "./core.js";
import { discoverRepositoryRoot } from "./git.js";
import { renderMarkdown } from "./report.js";

export const REVIEW_TOOL_NAME = "review_repository";

/**
 * Tighter than the CLI's limit: an MCP response is spent from a context
 * window, so a repository with thousands of changed files must not fill it.
 */
export const MAX_LISTED_FILES = 200;

/** Byte ceiling for the file list, since long paths make a count meaningless. */
export const MAX_LISTED_BYTES = 32 * 1024;

export const REVIEW_TOOL_TITLE = "Review Git repository";

export const REVIEW_TOOL_DESCRIPTION = `Inspect a Git repository and return a Markdown review report listing the files that differ from the base ref: committed changes, uncommitted working-tree changes, and untracked files. Results therefore reflect the working tree at the time of the call, not a commit alone.

This interface exposes no validation or shell-command input, and core prevents it from invoking runValidations. Explicit validations remain a human-invoked CLI capability (--validate). Git inspection disables several known configuration-based execution vectors as defense in depth, but it is not a sandbox: Git may consult local repository configuration and attributes that invoke external helpers. Use it only with repositories whose local .git/config is trusted. Cloned repository contents alone do not normally transfer .git/config, but local configuration remains part of the trust boundary.

Scope: only the repository the operator pinned when starting this server, and directories beneath it. Paths outside that root are rejected.`;

export const REVIEW_TOOL_ANNOTATIONS: ToolAnnotations = {
  title: REVIEW_TOOL_TITLE,
  // The SDK defines readOnlyHint as a claim that the tool does not modify its
  // environment. A locally configured Git helper may have arbitrary effects,
  // so use the SDK's conservative values rather than overstate the guarantee.
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

/**
 * `.strict()` is load-bearing: it makes an attempt to smuggle in an execution
 * parameter (e.g. `validationCommands`, which the starter accepted) fail with an
 * explicit validation error instead of being silently dropped.
 */
export const reviewRepositoryInputSchema = z
  .object({
    repoPath: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe(
        "Repository to inspect, relative to the server's pinned root. Omit for the root itself. Paths that resolve outside the root are rejected.",
      ),
    baseRef: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe(
        "Git ref to compare against. Defaults to origin/HEAD, then main, then master.",
      ),
  })
  .strict();

export type ReviewRepositoryInput = z.infer<typeof reviewRepositoryInputSchema>;

export class RepoPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoPathError";
  }
}

/**
 * Canonical form of a path, so confinement compares real locations rather than
 * two spellings of one. Falls back to a lexical resolve for paths that do not
 * exist yet — those fail later, in git, with a better message.
 */
function canonical(path: string): string {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
}

/** True when `target` is `rootPath` or lies beneath it. */
function isInside(rootPath: string, target: string): boolean {
  if (target === rootPath) return true;
  const rel = relative(rootPath, target);
  // A leading ".." segment, or an absolute result (a different Windows drive),
  // means the path is outside.
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Confines a client-supplied path to the root the operator pinned at startup.
 *
 * An MCP client is driven by a model whose context can include text from the
 * repository being inspected, so the path is treated as untrusted input rather
 * than as an operator decision. Canonicalising both sides is what stops a
 * symlink or junction inside the root from pointing out of it.
 */
export function resolveRepoPath(root: string, requested?: string): string {
  const rootPath = canonical(root);
  if (requested === undefined) return rootPath;

  const target = canonical(isAbsolute(requested) ? requested : resolve(rootPath, requested));
  if (!isInside(rootPath, target)) {
    throw new RepoPathError(
      `repoPath must stay inside the server's repository root (${rootPath}); got ${requested}.`,
    );
  }
  return target;
}

/**
 * Re-checks confinement against the repository git actually discovered.
 *
 * Checking the requested path is not enough: git searches upward for a working
 * tree, so pinning a subdirectory of a repository and asking for it resolves to
 * the whole parent repository. That passed the lexical check and then reported
 * the parent's files — a confinement bypass requiring no hostile input at all.
 */
export function assertDiscoveredRootAllowed(root: string, discoveredRoot: string): void {
  const rootPath = canonical(root);
  if (!isInside(rootPath, canonical(discoveredRoot))) {
    // The discovered path is deliberately not named: it is outside what this
    // client is allowed to know about, and naming it would leak the very
    // location the check exists to withhold.
    throw new RepoPathError(
      "Refusing to inspect: the requested path resolves to a Git working tree outside the " +
        `server's repository root (${rootPath}). Pin the server at a repository root rather ` +
        "than a subdirectory of one.",
    );
  }
}

function toErrorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: message }], isError: true };
}

/**
 * Builds the tool handler for a pinned repository root.
 *
 * Failures are returned as tool errors rather than thrown, so one bad request
 * does not tear down a long-lived stdio server.
 */
export function createReviewRepositoryHandler(root: string) {
  return async (input: ReviewRepositoryInput): Promise<CallToolResult> => {
    try {
      const requestedPath = resolveRepoPath(root, input.repoPath);
      // Resolve the repository first and re-check it, so an out-of-bounds
      // repository is refused before any inspection command runs against it.
      const repositoryPath = discoverRepositoryRoot(requestedPath);
      assertDiscoveredRootAllowed(root, repositoryPath);
      // Same core, same result type as the CLI — this adapter renders, it does
      // not re-implement review logic. No validation commands are passed, and
      // `allowValidation: false` means core would reject them if they were.
      const result = await reviewRepository(
        { repositoryPath, baseRef: input.baseRef },
        { allowValidation: false },
      );
      return {
        content: [
          {
            type: "text",
            text: renderMarkdown(result, {
              maxListedFiles: MAX_LISTED_FILES,
              maxListedBytes: MAX_LISTED_BYTES,
            }),
          },
        ],
      };
    } catch (error) {
      return toErrorResult(error);
    }
  };
}
