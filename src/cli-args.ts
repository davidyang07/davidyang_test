/**
 * Argument parsing and usage text for the `inspector` CLI.
 *
 * Kept separate from `cli.ts` so the contract (flags, errors, exit codes) can be
 * tested without executing the command.
 */

export const OUTPUT_FILE = "review-report.md";

/** Exit codes are part of the CLI contract — CI may gate on them. */
export const EXIT_OK = 0;
export const EXIT_USAGE_OR_FATAL = 1;
/** Reserved: report written, but a validation command failed. Not emitted yet. */
export const EXIT_VALIDATION_FAILED = 2;

export type OutputFormat = "markdown" | "json";

/** Formats `core.reviewRepository()` can actually produce today. */
export const IMPLEMENTED_FORMATS: OutputFormat[] = ["markdown"];

export type ParsedArgs =
  | { command: "help" }
  | {
      command: "review";
      repositoryPath: string;
      baseRef?: string;
      format: OutputFormat;
      validations: string[];
    };

/** A problem with what the user typed. Reported without a stack trace. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const USAGE = `Repository Inspector — inspect a Git repository and write a Markdown review report.

Usage:
  inspector review --repo <path> [options]
  inspector --help

Commands:
  review                    Inspect a repository and write ${OUTPUT_FILE} to the
                            current working directory.

Options:
  --repo <path>             Git repository to inspect. Required. Quote paths that
                            contain spaces.
  --base-ref <ref>          Ref to diff HEAD against. Default: main.
  --format <markdown|json>  Report format. Only "markdown" is implemented; "json"
                            is rejected rather than silently downgraded.
  --validate <command>      Shell command to run inside the repository after
                            inspection. Repeatable. Runs with the privileges of
                            the invoking shell, so it is a CLI-only capability
                            and is deliberately not exposed over MCP.
  -h, --help                Show this help.

Both "--flag value" and "--flag=value" are accepted.

Exit codes:
  0  Report written.
  1  Usage error, or the inspection failed.
  2  Reserved: report written but a validation command failed (not emitted yet).`;

const VALUE_FLAGS = new Set(["--repo", "--base-ref", "--format", "--validate"]);

function splitToken(token: string): { flag: string; inlineValue?: string } {
  const equals = token.indexOf("=");
  if (equals === -1) return { flag: token };
  return { flag: token.slice(0, equals), inlineValue: token.slice(equals + 1) };
}

export function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0];
  if (command === undefined) {
    throw new UsageError('No command given. Expected "review". Run "inspector --help".');
  }
  if (command === "-h" || command === "--help") {
    return { command: "help" };
  }
  if (command !== "review") {
    throw new UsageError(
      `Unknown command: ${command}. The only command is "review". Run "inspector --help".`,
    );
  }

  let repositoryPath: string | undefined;
  let baseRef: string | undefined;
  let format: OutputFormat = "markdown";
  const validations: string[] = [];

  for (let index = 1; index < argv.length; index++) {
    const token = argv[index];

    if (token === "-h" || token === "--help") {
      return { command: "help" };
    }
    if (!token.startsWith("-")) {
      throw new UsageError(
        `Unexpected argument: ${token}. Options must be named, e.g. --repo <path>.`,
      );
    }

    const { flag, inlineValue } = splitToken(token);
    if (!VALUE_FLAGS.has(flag)) {
      throw new UsageError(`Unknown option: ${flag}. Run "inspector --help".`);
    }

    let value = inlineValue;
    if (value === undefined) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new UsageError(`Option ${flag} requires a value, e.g. ${flag} <value>.`);
      }
      value = next;
      index++;
    }
    if (value === "") {
      throw new UsageError(`Option ${flag} requires a non-empty value.`);
    }

    switch (flag) {
      // The whole value is the path; splitting on whitespace would corrupt any
      // repository path containing a space.
      case "--repo":
        repositoryPath = value;
        break;
      case "--base-ref":
        baseRef = value;
        break;
      case "--format":
        format = parseFormat(value);
        break;
      case "--validate":
        validations.push(value);
        break;
    }
  }

  if (repositoryPath === undefined) {
    throw new UsageError('Missing required option --repo <path>. Run "inspector --help".');
  }

  return { command: "review", repositoryPath, baseRef, format, validations };
}

function parseFormat(value: string): OutputFormat {
  if (value !== "markdown" && value !== "json") {
    throw new UsageError(`Unsupported --format value: ${value}. Expected markdown or json.`);
  }
  if (!IMPLEMENTED_FORMATS.includes(value)) {
    throw new UsageError(
      `--format ${value} is declared in the request contract but not implemented: ` +
        "core.reviewRepository() returns Markdown only, so honouring it would mean writing " +
        `Markdown to a file the caller expects to be ${value}. Use --format markdown.`,
    );
  }
  return value;
}
