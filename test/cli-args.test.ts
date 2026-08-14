import { describe, expect, it } from "vitest";
import { DEFAULT_OUTPUT_FILE, USAGE, UsageError, parseArgs } from "../src/cli-args.js";

function parseReview(argv: string[]) {
  const args = parseArgs(argv);
  if (args.command !== "review") throw new Error("expected a review command");
  return args;
}

describe("parseArgs", () => {
  it("keeps repository paths that contain spaces intact", () => {
    const args = parseReview(["review", "--repo", "/work/my repo/inner dir"]);
    expect(args.repositoryPath).toBe("/work/my repo/inner dir");
  });

  it("accepts --flag=value as well as --flag value", () => {
    const args = parseReview(["review", "--repo=/work/my repo", "--base-ref=origin/main"]);
    expect(args.repositoryPath).toBe("/work/my repo");
    expect(args.baseRef).toBe("origin/main");
  });

  it("collects repeated --validate commands in order", () => {
    const args = parseReview([
      "review",
      "--repo",
      "/work/sample",
      "--validate",
      "npm test",
      "--validate",
      "npm run lint",
    ]);
    expect(args.validations).toEqual(["npm test", "npm run lint"]);
  });

  it("defaults to markdown and no base ref", () => {
    const args = parseReview(["review", "--repo", "/work/sample"]);
    expect(args.format).toBe("markdown");
    expect(args.baseRef).toBeUndefined();
  });

  it("rejects a missing option value instead of consuming the next flag", () => {
    expect(() => parseArgs(["review", "--repo", "--base-ref", "main"])).toThrow(
      /--repo requires a value/,
    );
    expect(() => parseArgs(["review", "--repo", "/work/sample", "--validate"])).toThrow(
      /--validate requires a value/,
    );
  });

  it("rejects an empty option value", () => {
    expect(() => parseArgs(["review", "--repo="])).toThrow(/non-empty value/);
  });

  it("rejects unknown options rather than ignoring them", () => {
    expect(() => parseArgs(["review", "--repo", "/work/sample", "--depth", "2"])).toThrow(
      /Unknown option: --depth/,
    );
  });

  it("rejects stray positional arguments", () => {
    expect(() => parseArgs(["review", "/work/sample"])).toThrow(/Unexpected argument/);
  });

  it("rejects an unknown command and a missing command", () => {
    expect(() => parseArgs(["inspect", "--repo", "/work/sample"])).toThrow(
      /Unknown command: inspect/,
    );
    expect(() => parseArgs([])).toThrow(/No command given/);
  });

  it("requires --repo", () => {
    expect(() => parseArgs(["review", "--base-ref", "main"])).toThrow(
      /Missing required option --repo/,
    );
  });

  it("throws UsageError, which the CLI reports without a stack trace", () => {
    expect(() => parseArgs(["review"])).toThrow(UsageError);
  });

  it("returns help for --help anywhere in the command line", () => {
    expect(parseArgs(["--help"]).command).toBe("help");
    expect(parseArgs(["review", "--repo", "/work/sample", "-h"]).command).toBe("help");
  });
});

describe("--format contract", () => {
  it("defaults to markdown and accepts both real formats", () => {
    expect(parseReview(["review", "--repo", "/r"]).format).toBe("markdown");
    expect(parseReview(["review", "--repo", "/r", "--format", "markdown"]).format).toBe("markdown");
    expect(parseReview(["review", "--repo", "/r", "--format", "json"]).format).toBe("json");
  });

  it("rejects an unknown format value", () => {
    expect(() => parseArgs(["review", "--repo", "/r", "--format", "xml"])).toThrow(
      /Unsupported --format value: xml/,
    );
  });
});

describe("--out", () => {
  it("is optional and taken verbatim, including paths with spaces", () => {
    expect(parseReview(["review", "--repo", "/r"]).outputPath).toBeUndefined();
    expect(
      parseReview(["review", "--repo", "/r", "--out", "../out dir/report.md"]).outputPath,
    ).toBe("../out dir/report.md");
  });
});

describe("USAGE", () => {
  it("documents the default output files, exit codes and the CLI-only capability", () => {
    expect(USAGE).toContain(DEFAULT_OUTPUT_FILE.markdown);
    expect(USAGE).toContain(DEFAULT_OUTPUT_FILE.json);
    expect(USAGE).toContain("--base-ref");
    expect(USAGE).toMatch(/Exit codes/);
    expect(USAGE).toMatch(/not exposed over MCP/);
  });

  it("states that a failed validation does not change the exit code", () => {
    expect(USAGE).toMatch(/FAILED does not change this/);
  });
});
