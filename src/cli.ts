#!/usr/bin/env node
import { statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_OUTPUT_FILE,
  EXIT_OK,
  EXIT_USAGE_OR_FATAL,
  EXIT_VALIDATION_FAILED,
  USAGE,
  UsageError,
  parseArgs,
} from "./cli-args.js";
import { reviewRepository } from "./core.js";
import { renderJson, renderMarkdown } from "./report.js";

/**
 * Turns an unknown thrown value into something a developer can act on: message
 * first, subprocess stderr second, never a raw stack dump.
 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const stderr = (error as { stderr?: unknown }).stderr;
  const detail =
    typeof stderr === "string"
      ? stderr.trim()
      : Buffer.isBuffer(stderr)
        ? stderr.toString("utf8").trim()
        : "";
  // execFileSync already folds stderr into its message; don't print it twice.
  return detail && !error.message.includes(detail)
    ? `${error.message}\n${detail}`
    : error.message;
}

/**
 * Rejects an output path that cannot be written, before any work is done.
 *
 * Only the cheap, certain cases: the parent directory must exist and be a
 * directory, and the target itself must not be one. Anything subtler (a race,
 * a permission change) still surfaces from the write itself.
 */
function assertWritableOutput(outputPath: string): void {
  const parent = dirname(outputPath);
  let parentStats;
  try {
    parentStats = statSync(parent);
  } catch {
    throw new UsageError(
      `Cannot write the report: directory does not exist: ${parent}. ` +
        "Create it first, or choose another --out path.",
    );
  }
  if (!parentStats.isDirectory()) {
    throw new UsageError(`Cannot write the report: not a directory: ${parent}.`);
  }

  try {
    if (statSync(outputPath).isDirectory()) {
      throw new UsageError(
        `Cannot write the report: --out points at a directory: ${outputPath}. ` +
          "Give a file path.",
      );
    }
  } catch (error) {
    // Not existing yet is the normal case; only a real directory is an error.
    if (error instanceof UsageError) throw error;
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help") {
    console.log(USAGE);
    return EXIT_OK;
  }

  // Checked before the review, not after: validations can take minutes, and
  // discovering an unusable --out only once they have finished throws that work
  // away and reports a write error in place of their result.
  const outputPath = resolve(process.cwd(), args.outputPath ?? DEFAULT_OUTPUT_FILE[args.format]);
  assertWritableOutput(outputPath);

  // Path and repository validation belong to git.ts, which already reports a
  // missing directory, a non-directory and a non-repository distinctly.
  const result = await reviewRepository(
    {
      repositoryPath: args.repositoryPath,
      baseRef: args.baseRef,
      // The developer running the CLI authorised these by typing them.
      validationCommands: args.validations,
    },
    { allowValidation: true },
  );

  const report = args.format === "json" ? renderJson(result) : renderMarkdown(result);
  writeFileSync(outputPath, report, "utf8");

  const failed = result.validationResults.filter((item) => item.status === "failed").length;
  const summary = `${result.changedFiles.length} changed file(s), ${result.validationResults.length} validation(s), ${failed} failed`;
  console.log(`Review report written to ${outputPath} — ${summary}`);

  // The inspection itself succeeded either way; only the caller decides whether
  // a failed validation should also fail the command.
  return args.failOnValidation && failed > 0 ? EXIT_VALIDATION_FAILED : EXIT_OK;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof UsageError) {
      console.error(`error: ${error.message}`);
    } else {
      console.error(`error: ${describeError(error)}`);
    }
    process.exitCode = EXIT_USAGE_OR_FATAL;
  });
