import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_LISTED_BYTES,
  DEFAULT_MAX_LISTED_FILES,
  fencedBlock,
  renderJson,
  renderMarkdown,
} from "../src/report.js";
import type { ReviewResult } from "../src/types.js";

function result(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    repositoryPath: "/work/sample",
    baseRef: "main",
    changedFiles: [],
    validationResults: [],
    ...overrides,
  };
}

/**
 * The document with every fenced block removed — i.e. the part a Markdown
 * reader interprets as structure. Content that stays inside a fence is
 * contained; content that reaches this text is not.
 */
function outsideFences(markdown: string): string {
  const kept: string[] = [];
  let fence: string | undefined;

  for (const line of markdown.split("\n")) {
    const opening = /^(`{3,})\s*$/.exec(line);
    if (fence === undefined) {
      if (opening) {
        fence = opening[1];
        continue;
      }
      kept.push(line);
      continue;
    }
    if (line === fence) fence = undefined;
  }
  return kept.join("\n");
}

/** Fenced blocks a Markdown reader would see as code, in document order. */
function fencedBodies(markdown: string): string[] {
  const bodies: string[] = [];
  const lines = markdown.split("\n");
  let fence: string | undefined;
  let current: string[] = [];

  for (const line of lines) {
    const opening = /^(`{3,})\s*$/.exec(line);
    if (fence === undefined) {
      if (opening) fence = opening[1];
      continue;
    }
    if (line === fence) {
      bodies.push(current.join("\n"));
      current = [];
      fence = undefined;
      continue;
    }
    current.push(line);
  }
  return bodies;
}

describe("renderMarkdown", () => {
  it("reports the repository, base ref and counts", () => {
    const markdown = renderMarkdown(
      result({
        changedFiles: [{ path: "src/index.ts", status: "modified" }],
        validationResults: [{ command: "npm test", status: "passed", output: "ok" }],
      }),
    );

    expect(markdown).toContain("`/work/sample`");
    expect(markdown).toContain("Base ref: `main`");
    expect(markdown).toContain("Changed files: 1");
    expect(markdown).toContain("Validations: 1 (0 failed)");
  });

  it("shows PASSED and FAILED per validation", () => {
    const markdown = renderMarkdown(
      result({
        validationResults: [
          { command: "npm test", status: "passed", output: "ok" },
          { command: "npm run lint", status: "failed", output: "1 problem" },
        ],
      }),
    );

    expect(markdown).toContain("### PASSED: `npm test`");
    expect(markdown).toContain("### FAILED: `npm run lint`");
    expect(markdown).toContain("Validations: 2 (1 failed)");
  });

  it("renders a rename as previous path -> new path", () => {
    const markdown = renderMarkdown(
      result({
        changedFiles: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
      }),
    );

    expect(markdown).toContain("- `src/old.ts` -> `src/new.ts` (renamed)");
  });

  it("states the none cases instead of leaving empty sections", () => {
    const markdown = renderMarkdown(result());

    expect(markdown).toContain("_No changed files._");
    expect(markdown).toContain("_No validation commands were run._");
  });

  it("says so when no base ref could be resolved, rather than implying a comparison", () => {
    const markdown = renderMarkdown(result({ baseRef: null }));

    expect(markdown).toMatch(/Base ref: _none found/);
  });

  it("keeps validation output inside its fence even when the output contains one", () => {
    const hostile = ["```", "## INJECTED HEADING", "fabricated", "```"].join("\n");
    const markdown = renderMarkdown(
      result({ validationResults: [{ command: "sh ./x", status: "failed", output: hostile }] }),
    );

    // The payload survives verbatim as code...
    expect(fencedBodies(markdown)).toEqual([hostile]);
    // ...and none of it escapes into the document's own structure. The starter
    // failed here: its bare ``` fence let the payload close the block early.
    expect(outsideFences(markdown)).not.toContain("INJECTED HEADING");
    expect(outsideFences(markdown)).not.toContain("fabricated");
  });

  it("neutralises newlines in a filename so a path cannot forge report structure", () => {
    const markdown = renderMarkdown(
      result({ changedFiles: [{ path: "a\n## FORGED HEADING\nb.txt", status: "added" }] }),
    );

    expect(markdown).not.toMatch(/^## FORGED HEADING$/m);
    expect(markdown).toContain("a\\n## FORGED HEADING\\nb.txt");
  });

  it("keeps a command containing backticks inside its inline span", () => {
    const markdown = renderMarkdown(
      result({
        validationResults: [{ command: "echo `whoami`", status: "passed", output: "" }],
      }),
    );

    // CommonMark strips one padding space each side, so the rendered command
    // reads exactly `echo `whoami``; the span cannot end early.
    expect(markdown).toContain("### PASSED: `` echo `whoami` ``");
  });

  it("bounds the file list and says how many were omitted", () => {
    const changedFiles = Array.from({ length: 7 }, (_, index) => ({
      path: `file-${index}.txt`,
      status: "added" as const,
    }));

    const markdown = renderMarkdown(result({ changedFiles }), { maxListedFiles: 3 });

    expect(markdown).toContain("- `file-2.txt` (added)");
    expect(markdown).not.toContain("- `file-3.txt` (added)");
    expect(markdown).toContain("4 more files not listed (7 total)");
    // The count in the header stays truthful about the whole repository.
    expect(markdown).toContain("Changed files: 7");
  });

  it("is deterministic for equal input", () => {
    const input = result({
      changedFiles: [{ path: "a.txt", status: "added" }],
      validationResults: [{ command: "x", status: "failed", output: "boom" }],
    });

    expect(renderMarkdown(input)).toBe(renderMarkdown(input));
  });

  it("defaults to a bounded file list", () => {
    expect(DEFAULT_MAX_LISTED_FILES).toBeGreaterThan(0);
  });
});

describe("fencedBlock", () => {
  it("uses a fence longer than the longest backtick run inside", () => {
    expect(fencedBlock("````")).toBe("`````\n````\n`````");
    expect(fencedBlock("plain")).toBe("```\nplain\n```");
  });
});

describe("renderJson", () => {
  it("serialises the review result itself, adding no fields", () => {
    const input = result({
      baseRef: null,
      changedFiles: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
      validationResults: [{ command: "npm test", status: "failed", output: "boom" }],
    });

    const parsed = JSON.parse(renderJson(input));

    expect(parsed).toEqual(input);
    expect(Object.keys(parsed).sort()).toEqual([
      "baseRef",
      "changedFiles",
      "repositoryPath",
      "validationResults",
    ]);
  });

  it("keeps hostile content as data rather than markup", () => {
    const input = result({
      validationResults: [{ command: "x", status: "failed", output: "```\n## H\n" }],
    });

    expect(JSON.parse(renderJson(input)).validationResults[0].output).toBe("```\n## H\n");
  });

  it("ends with a newline so it appends cleanly in shells", () => {
    expect(renderJson(result()).endsWith("}\n")).toBe(true);
  });
});

describe("format equivalence", () => {
  it("renders both formats from one ReviewResult without re-inspecting", () => {
    const input = result({
      changedFiles: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
      validationResults: [{ command: "npm test", status: "failed", output: "boom" }],
    });

    const parsed = JSON.parse(renderJson(input)) as ReviewResult;
    const markdown = renderMarkdown(input);

    // Same facts, two presentations: every file and verdict in the JSON is
    // visible in the Markdown.
    expect(parsed.changedFiles).toEqual(input.changedFiles);
    expect(markdown).toContain("`src/old.ts` -> `src/new.ts` (renamed)");
    expect(markdown).toContain("### FAILED: `npm test`");
    expect(renderMarkdown(parsed)).toBe(markdown);
  });
});

describe("output size is bounded in bytes, not just item count", () => {
  /**
   * A file count is not a size bound: paths have no length limit and renames
   * render two of them, so a few hundred entries can still be megabytes. MCP
   * spends this from a context window.
   */
  it("stops listing once the byte budget is spent", () => {
    const longPath = "d".repeat(400);
    const changedFiles = Array.from({ length: 200 }, (_, index) => ({
      path: `${longPath}/file-${index}.txt`,
      status: "added" as const,
    }));

    const markdown = renderMarkdown(result({ changedFiles }), {
      maxListedFiles: 200,
      maxListedBytes: 4096,
    });

    expect(Buffer.byteLength(markdown, "utf8")).toBeLessThan(8192);
    expect(markdown).toMatch(/more files not listed \(200 total\)/);
    expect(markdown).toContain("Changed files: 200");
  });

  it("truncates only between whole list items", () => {
    const changedFiles = Array.from({ length: 50 }, (_, index) => ({
      path: `${"p".repeat(100)}-${index}.txt`,
      status: "added" as const,
    }));

    const markdown = renderMarkdown(result({ changedFiles }), { maxListedBytes: 900 });

    for (const line of markdown.split("\n")) {
      // Every rendered entry is a complete, closed inline-code span.
      if (line.startsWith("- `")) {
        expect(line.endsWith("(added)")).toBe(true);
      }
    }
  });

  it("counts multi-byte paths by bytes rather than characters", () => {
    const changedFiles = Array.from({ length: 100 }, (_, index) => ({
      path: `${"é".repeat(200)}-${index}.txt`,
      status: "added" as const,
    }));

    const markdown = renderMarkdown(result({ changedFiles }), { maxListedBytes: 2048 });

    expect(Buffer.byteLength(markdown, "utf8")).toBeLessThan(4096);
  });

  it("has a bounded default", () => {
    expect(DEFAULT_MAX_LISTED_BYTES).toBeGreaterThan(0);
  });
});

describe("misleading-structure containment", () => {
  it("escapes bidirectional overrides that would disguise a filename", () => {
    const markdown = renderMarkdown(
      result({ changedFiles: [{ path: "gnp.‮gpj.exe", status: "added" }] }),
    );

    expect(markdown).not.toContain("‮");
    expect(markdown).toContain("\\u202e");
  });
});
