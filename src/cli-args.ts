/**
 * Argument parsing and usage text for the `inspector` CLI.
 *
 * Kept separate from `cli.ts` so the contract (flags, errors, exit codes) can be
 * tested without executing the command.
 */

export type OutputFormat = "markdown" | "json";

/** Default report filename per format, relative to the current directory. */
export const DEFAULT_OUTPUT_FILE: Record<OutputFormat, string> = {
  markdown: "review-report.md",
  json: "review-report.json",
};

/**
 * Exit codes are part of the CLI contract.
 *
 * By default a failing validation command is a *result*, not an inspector
 * failure: the tool was asked to report what happened and did so. `git diff`
 * behaves the same way — differences are reported with status 0 unless you ask
 * for `--exit-code`.
 *
 * But a caller who passed `--validate` did express intent to run a check, and
 * making them parse a report to discover the outcome is fragile. So the gate is
 * available explicitly: `--fail-on-validation` exits 2 when the inspection
 * succeeded but a validation failed. 2 is distinct from 1 so "your tests are
 * red" is never confused with "the inspector broke".
 */
export const EXIT_OK = 0;
export const EXIT_USAGE_OR_FATAL = 1;
export const EXIT_VALIDATION_FAILED = 2;

export type ParsedArgs =
  | { command: "help" }
  | {
      command: "review";
      repositoryPath: string;
      baseRef?: string;
      format: OutputFormat;
      outputPath?: string;
      validations: string[];
      failOnValidation: boolean;
    };

/** A problem with what the user typed. Reported without a stack trace. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const USAGE = `Repository Inspector — inspect a Git repository and write a review report.

Usage:
  inspector review --repo <path> [options]
  inspector --help

Commands:
  review                    Inspect a repository and write a report.

Options:
  --repo <path>             Git repository to inspect. Required. Quote paths that
                            contain spaces.
  --base-ref <ref>          Ref to diff HEAD against. Defaults to origin/HEAD,
                            then main, then master.
  --format <markdown|json>  Report format. Default: markdown. Both are real
                            renderings of the same review result.
  --out <path>              Where to write the report. Defaults to
                            ${DEFAULT_OUTPUT_FILE.markdown} or ${DEFAULT_OUTPUT_FILE.json}
                            in the current directory, depending on --format.
  --fail-on-validation      Exit 2 if the inspection succeeded but a validation
                            command failed. Off by default.
  --validate <command>      Shell command to run inside the repository after
                            inspection. Repeatable. Runs with the privileges of
                            the invoking shell, so it is a CLI-only capability
                            and is deliberately not exposed over MCP.
  -h, --help                Show this help.

Both "--flag value" and "--flag=value" are accepted.

Exit codes:
  0  The inspection completed and the report was written. A validation command
     reporting FAILED does not change this unless --fail-on-validation is given.
  1  Usage error, or the inspection itself failed.
  2  Only with --fail-on-validation: the report was written, but a validation
     command failed.`;

const VALUE_FLAGS = new Set(["--repo", "--base-ref", "--format", "--out", "--validate"]);
/** Flags that take no value. */
const BOOLEAN_FLAGS = new Set(["--fail-on-validation"]);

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
  let outputPath: string | undefined;
  let failOnValidation = false;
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
    if (BOOLEAN_FLAGS.has(flag)) {
      if (inlineValue !== undefined) {
        throw new UsageError(`Option ${flag} does not take a value.`);
      }
      failOnValidation = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) {
      throw new UsageError(`Unknown option: ${flag}. Run "inspector --help".`);
    }

    let value = inlineValue;
    if (value === undefined) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new UsageError(
          `Option ${flag} requires a value, e.g. ${flag} <value>. ` +
            `For a value that itself begins with "-", use ${flag}=<value>.`,
        );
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
      case "--out":
        outputPath = value;
        break;
      case "--validate":
        validations.push(value);
        break;
    }
  }

  if (repositoryPath === undefined) {
    throw new UsageError('Missing required option --repo <path>. Run "inspector --help".');
  }

  return {
    command: "review",
    repositoryPath,
    baseRef,
    format,
    outputPath,
    validations,
    failOnValidation,
  };
}

function parseFormat(value: string): OutputFormat {
  if (value !== "markdown" && value !== "json") {
    throw new UsageError(`Unsupported --format value: ${value}. Expected markdown or json.`);
  }
  return value;
}
