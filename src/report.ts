import type { ChangedFile, ReviewResult } from "./types.js";

/**
 * Maximum changed files listed in Markdown. Markdown is read by humans and by
 * AI clients paying for it in context, so the rendered list is bounded and says
 * so; JSON is left complete for scripts.
 */
export const DEFAULT_MAX_LISTED_FILES = 500;

/**
 * Byte ceiling for the rendered file list.
 *
 * A file *count* is not a size bound: paths have no length limit, and renames
 * render two of them, so a few hundred entries can still be megabytes. The
 * budget is what actually makes the claim "MCP output is bounded" true.
 */
export const DEFAULT_MAX_LISTED_BYTES = 256 * 1024;

export type MarkdownOptions = {
  maxListedFiles?: number;
  maxListedBytes?: number;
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
  // C0/DEL, plus the bidirectional formatting characters. Those do not alter
  // Markdown structure, but they reorder how a path is *displayed*, so a file
  // could be made to read as a different name than the one actually reported.
  const unsafe = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  return text.replace(unsafe, (character) => {
    switch (character) {
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      default: {
        const code = character.charCodeAt(0);
        return code <= 0xff
          ? `\\x${code.toString(16).padStart(2, "0")}`
          : `\\u${code.toString(16).padStart(4, "0")}`;
      }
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

function changedFilesSection(files: ChangedFile[], limit: number, byteBudget: number): string[] {
  if (files.length === 0) {
    return ["_No changed files._"];
  }

  const lines: string[] = [];
  let bytes = 0;
  // Truncation only ever happens between whole list items, so the output is
  // always valid Markdown and never a half-rendered path.
  for (const file of files.slice(0, limit)) {
    const line = `- ${describeChangedFile(file)}`;
    const size = Buffer.byteLength(line, "utf8") + 1;
    if (bytes + size > byteBudget) {
      break;
    }
    lines.push(line);
    bytes += size;
  }

  const omitted = files.length - lines.length;
  if (omitted > 0) {
    lines.push(`- _… ${omitted} more files not listed (${files.length} total)._`);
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
  const byteBudget = options.maxListedBytes ?? DEFAULT_MAX_LISTED_BYTES;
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
    ...changedFilesSection(result.changedFiles, limit, byteBudget),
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
