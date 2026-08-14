/**
 * The MCP `review_repository` tool contract.
 *
 * Kept separate from `mcp-server.ts` (transport wiring only) so the input
 * schema, the trust-boundary checks, and the handler can be tested without
 * standing up a stdio server.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { reviewRepository } from "./core.js";
import { renderMarkdown } from "./report.js";

export const REVIEW_TOOL_NAME = "review_repository";

/**
 * Tighter than the CLI's limit: an MCP response is spent from a context
 * window, so a repository with thousands of changed files must not fill it.
 */
export const MAX_LISTED_FILES = 200;

export const REVIEW_TOOL_TITLE = "Review Git repository";

export const REVIEW_TOOL_DESCRIPTION = `Inspect a Git repository and return a Markdown review report listing the files changed between a base ref and HEAD.

Read-only. This tool cannot execute commands: it runs no build, test, lint, or other validation, and it accepts no command input of any kind. Requests to run commands cannot be satisfied here — a human must run them from the Repository Inspector CLI (--validate).

Scope: only the repository the operator pinned when starting this server, and directories beneath it. Paths outside that root are rejected.`;

export const REVIEW_TOOL_ANNOTATIONS: ToolAnnotations = {
  title: REVIEW_TOOL_TITLE,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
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
      .optional()
      .describe(
        "Repository to inspect, relative to the server's pinned root. Omit for the root itself. Paths that resolve outside the root are rejected.",
      ),
    baseRef: z
      .string()
      .min(1)
      .optional()
      .describe("Git ref to diff HEAD against. Defaults to main."),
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
 * Confines a client-supplied path to the root the operator pinned at startup.
 *
 * An MCP client is driven by a model whose context can include text from the
 * repository being inspected, so the path is treated as untrusted input rather
 * than as an operator decision.
 */
export function resolveRepoPath(root: string, requested?: string): string {
  const rootPath = resolve(root);
  if (requested === undefined) return rootPath;

  const target = isAbsolute(requested) ? resolve(requested) : resolve(rootPath, requested);
  const rel = relative(rootPath, target);
  // `rel` is "" for the root itself; a leading ".." segment or an absolute
  // result (different drive on Windows) means the path escaped.
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new RepoPathError(
      `repoPath must stay inside the server's repository root (${rootPath}); got ${requested}.`,
    );
  }
  return target;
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
      const repositoryPath = resolveRepoPath(root, input.repoPath);
      // Same core, same result type as the CLI — this adapter renders, it does
      // not re-implement review logic. No validation commands are passed, and
      // `allowValidation: false` means core would reject them if they were.
      const result = await reviewRepository(
        { repositoryPath, baseRef: input.baseRef },
        { allowValidation: false },
      );
      return {
        content: [
          { type: "text", text: renderMarkdown(result, { maxListedFiles: MAX_LISTED_FILES }) },
        ],
      };
    } catch (error) {
      return toErrorResult(error);
    }
  };
}
