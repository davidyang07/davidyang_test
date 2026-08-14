export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed" | "untracked";

export type ChangedFile = {
  path: string;
  status: ChangedFileStatus;
  /** Path the file had in the base revision. Only set when status is "renamed". */
  previousPath?: string;
};

export type ValidationResult = {
  command: string;
  status: "passed" | "failed";
  output: string;
};

export type ReviewRequest = {
  repositoryPath: string;
  baseRef?: string;
  /**
   * Shell commands to run inside the repository. Executing these is a
   * privileged capability, so a caller must also hold `allowValidation`
   * (see `ReviewCapabilities`).
   */
  validationCommands?: string[];
};

/**
 * What the calling interface is permitted to do.
 *
 * Passed explicitly at every call site so an adapter's trust level is stated
 * rather than assumed, and so the boundary can be tested directly.
 */
export type ReviewCapabilities = {
  /**
   * Run `validationCommands`. True for the CLI, where a developer authorised
   * the command by typing it; false for MCP, where the request originates from
   * a model whose context may include untrusted repository content.
   */
  allowValidation: boolean;
};

/**
 * The result of a review, independent of how it is presented.
 *
 * Both the Markdown and JSON renderers are pure functions of this value, which
 * is what keeps the CLI and MCP interfaces behaviourally consistent.
 */
export type ReviewResult = {
  /** Working-tree root as git resolved it, which may be above the requested path. */
  repositoryPath: string;
  /**
   * Revision the committed changes were compared against, or null when no
   * trunk could be identified. Null is reported, never silently treated as
   * "no changes".
   */
  baseRef: string | null;
  changedFiles: ChangedFile[];
  validationResults: ValidationResult[];
};
