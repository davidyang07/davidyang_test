#!/usr/bin/env node
import { statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  EXIT_OK,
  EXIT_USAGE_OR_FATAL,
  OUTPUT_FILE,
  USAGE,
  UsageError,
  parseArgs,
} from "./cli-args.js";
import { reviewRepository } from "./core.js";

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

function assertReadableDirectory(repositoryPath: string): void {
  let stats;
  try {
    stats = statSync(repositoryPath);
  } catch (error) {
    throw new UsageError(
      `Cannot read repository path ${repositoryPath}: ${describeError(error)}`,
    );
  }
  if (!stats.isDirectory()) {
    throw new UsageError(`Repository path is not a directory: ${repositoryPath}`);
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help") {
    console.log(USAGE);
    return EXIT_OK;
  }

  assertReadableDirectory(args.repositoryPath);

  const report = await reviewRepository({
    repositoryPath: args.repositoryPath,
    baseRef: args.baseRef,
    // The developer running the CLI authorised these by typing them.
    validationCommands: args.validations,
    format: args.format,
  });

  const outputPath = resolve(process.cwd(), OUTPUT_FILE);
  writeFileSync(outputPath, report, "utf8");
  console.log(`Review report written to ${outputPath}`);
  return EXIT_OK;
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
