#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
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

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help") {
    console.log(USAGE);
    return EXIT_OK;
  }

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
  const outputPath = resolve(process.cwd(), args.outputPath ?? DEFAULT_OUTPUT_FILE[args.format]);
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
