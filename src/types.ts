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
  validationCommands?: string[];
  format?: "markdown" | "json";
};