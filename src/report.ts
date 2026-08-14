import type { ChangedFile, ReviewResult } from "./types.js";

/**
 * Maximum changed files listed in Markdown. Markdown is read by humans and by
 * AI clients paying for it in context, so the rendered list is bounded and says
 * so; JSON is left complete for scripts.
 */
export const DEFAULT_MAX_LISTED_FILES = 500;

export type MarkdownOptions = {
  maxListedFiles?: number;
};

/**
 * Renders text that came from a filename or a subprocess so it cannot alter the
 * structure of the document around it.
 *
 * Newlines are the important case: Git permits them in filenames, and a raw
 * newline inside a list item would let a crafted path open a heading or a fence
 * of its own. Control characters are escaped rather than stripped so the value
 * stays readable and two different paths never render identically.
 */
function escapeControlCharacters(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, (character) => {
    switch (character) {
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      default:
        return `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`;
    }
  });
}

/** Longest run of backticks in `text`, used to pick a delimiter that clears it. */
function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

/**
 * Formats a value as inline code. The delimiter is always longer than any
 * backtick run inside, per CommonMark, so content containing backticks cannot
 * end the span early.
 */
export function inlineCode(value: string): string {
  const text = escapeControlCharacters(value);
  const delimiter = "`".repeat(longestBacktickRun(text) + 1);
  // A span whose content starts or ends with a backtick needs padding spaces,
  // which CommonMark strips when rendering.
  const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delimiter}${padding}${text}${padding}${delimiter}`;
}

/**
 * Wraps subprocess output in a fenced block that the output cannot escape.
 *
 * The starter used a bare three-backtick fence, so a command printing ``` broke
 * out and could inject arbitrary Markdown structure into the report.
 */
export function fencedBlock(text: string): string {
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  // A trailing newline inside the block would otherwise merge with the closing
  // fence line; normalising keeps output identical for equal input.
  const body = text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return `${fence}\n${body}\n${fence}`;
}

function describeChangedFile(file: ChangedFile): string {
  if (file.status === "renamed" && file.previousPath !== undefined) {
    return `${inlineCode(file.previousPath)} -> ${inlineCode(file.path)} (renamed)`;
  }
  return `${inlineCode(file.path)} (${file.status})`;
}

function changedFilesSection(files: ChangedFile[], limit: number): string[] {
  if (files.length === 0) {
    return ["_No changed files._"];
  }

  const lines = files.slice(0, limit).map((file) => `- ${describeChangedFile(file)}`);
  if (files.length > limit) {
    lines.push(`- _… ${files.length - limit} more files not listed (${files.length} total)._`);
  }
  return lines;
}

function validationSection(result: ReviewResult): string[] {
  if (result.validationResults.length === 0) {
    return ["_No validation commands were run._"];
  }

  const lines: string[] = [];
  for (const validation of result.validationResults) {
    const verdict = validation.status === "passed" ? "PASSED" : "FAILED";
    lines.push(`### ${verdict}: ${inlineCode(validation.command)}`, "", fencedBlock(validation.output), "");
  }
  lines.pop();
  return lines;
}

/**
 * Renders a review as Markdown. A pure function of `result`, so the CLI and MCP
 * present identical findings for identical inspections.
 */
export function renderMarkdown(result: ReviewResult, options: MarkdownOptions = {}): string {
  const limit = options.maxListedFiles ?? DEFAULT_MAX_LISTED_FILES;
  const failed = result.validationResults.filter((item) => item.status === "failed").length;

  const lines = [
    "# Review report",
    "",
    `- Repository: ${inlineCode(result.repositoryPath)}`,
    `- Base ref: ${
      result.baseRef === null
        ? "_none found — reporting working-tree changes only_"
        : inlineCode(result.baseRef)
    }`,
    `- Changed files: ${result.changedFiles.length}`,
    `- Validations: ${result.validationResults.length} (${failed} failed)`,
    "",
    "## Changed files",
    "",
    ...changedFilesSection(result.changedFiles, limit),
    "",
    "## Validation",
    "",
    ...validationSection(result),
    "",
  ];

  return lines.join("\n");
}

/**
 * Renders the same `ReviewResult` as JSON, for scripts and AI tooling.
 *
 * Serialises the review result as-is — no fields exist only in this format, so
 * the two renderings cannot disagree about what was found.
 */
export function renderJson(result: ReviewResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}
