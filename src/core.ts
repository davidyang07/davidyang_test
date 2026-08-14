import { inspectChanges } from "./git.js";
import type { ReviewCapabilities, ReviewRequest, ReviewResult } from "./types.js";
import { runValidations } from "./validation.js";

/**
 * Raised when a caller asks for a capability its interface does not hold.
 *
 * Distinct from a usage error: the request is well-formed, but this interface
 * is not allowed to make it.
 */
export class CapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapabilityError";
  }
}

/**
 * Runs a repository review and returns structured data.
 *
 * Presentation lives in `report.ts`. Core deliberately returns no Markdown, so
 * the CLI and MCP adapters cannot drift apart by formatting their own.
 *
 * `capabilities` is required rather than defaulted: a missing default would
 * silently pick a trust level, and the safe choice is to make every caller
 * state one.
 */
export async function reviewRepository(
  request: ReviewRequest,
  capabilities: ReviewCapabilities,
): Promise<ReviewResult> {
  const commands = request.validationCommands ?? [];

  // Enforced here, not in the adapters: one checked boundary rather than a
  // convention each adapter has to remember.
  if (commands.length > 0 && !capabilities.allowValidation) {
    throw new CapabilityError(
      "This interface cannot run validation commands. Command execution is available " +
        "only from the Repository Inspector CLI (--validate), where a developer authorises it.",
    );
  }

  const inspection = inspectChanges(request.repositoryPath, request.baseRef);

  // Validations run from the resolved root so a command sees the whole
  // repository, matching the paths reported above it.
  const validationResults = await runValidations(commands, inspection.root);

  return {
    repositoryPath: inspection.root,
    baseRef: inspection.baseRef,
    changedFiles: inspection.changedFiles,
    validationResults,
  };
}
