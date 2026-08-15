import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runValidation, runValidations } from "../src/validation.js";

const VALIDATION_MODULE = fileURLToPath(new URL("../src/validation.ts", import.meta.url));
const TSX = import.meta.resolve("tsx");

let workdir: string;

beforeAll(() => {
  workdir = mkdtempSync(join(tmpdir(), "inspector-validation-"));
});

afterAll(() => {
  rmSync(workdir, { recursive: true, force: true });
});

/**
 * Builds a shell command that runs `source` with the current Node binary.
 * Using a script file (rather than `node -e`) keeps quoting identical on
 * cmd.exe and POSIX shells.
 */
function nodeCommand(name: string, source: string): string {
  const scriptPath = join(workdir, `${name}.mjs`);
  writeFileSync(scriptPath, source, "utf8");
  return `"${process.execPath}" "${scriptPath}"`;
}

describe("runValidation", () => {
  it("reports a successful command as passed and keeps its stdout", async () => {
    const result = await runValidation(
      nodeCommand("ok", 'console.log("hello from stdout");'),
      workdir,
    );

    expect(result.status).toBe("passed");
    expect(result.output).toContain("exit code 0");
    expect(result.output).toContain("hello from stdout");
    expect(result.output).toContain("--- stderr ---");
  });

  it("keeps stderr written by a successful command", async () => {
    const result = await runValidation(
      nodeCommand("warn", 'console.error("deprecation warning");'),
      workdir,
    );

    expect(result.status).toBe("passed");
    expect(result.output).toContain("deprecation warning");
  });

  it("resolves as failed on a non-zero exit instead of throwing", async () => {
    const result = await runValidation(
      nodeCommand(
        "fail",
        'console.log("2 passing");console.error("1 failing: expected true");process.exit(3);',
      ),
      workdir,
    );

    expect(result.status).toBe("failed");
    expect(result.output).toContain("exit code 3");
    // The failure output has to be useful on its own: both streams survive.
    expect(result.output).toContain("2 passing");
    expect(result.output).toContain("1 failing: expected true");
  });

  it("reports a command that cannot start as failed", async () => {
    const result = await runValidation(
      `"${join(workdir, "does-not-exist.mjs")}" --nope`,
      workdir,
    );

    expect(result.status).toBe("failed");
    expect(result.command).toContain("does-not-exist.mjs");
  });

  it("times out a hanging command and reports the timeout", async () => {
    const result = await runValidation(
      nodeCommand("hang", "setInterval(() => {}, 1000);"),
      workdir,
      { timeoutMs: 300 },
    );

    expect(result.status).toBe("failed");
    expect(result.output).toContain("timed out after 300ms");
  });

  it("kills the process tree on timeout so no work happens afterwards", async () => {
    const marker = join(workdir, "marker.txt");
    const source = `import { writeFileSync } from "node:fs";
setTimeout(() => writeFileSync(${JSON.stringify(marker)}, "leaked"), 1500);`;

    const result = await runValidation(nodeCommand("leak", source), workdir, { timeoutMs: 250 });
    expect(result.status).toBe("failed");

    // Wait past the point where a surviving child would have written the marker.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  it("bounds captured output and marks the truncation explicitly", async () => {
    const result = await runValidation(
      nodeCommand("loud", 'process.stdout.write("a".repeat(200_000));'),
      workdir,
      { maxOutputBytes: 1024 },
    );

    expect(result.status).toBe("passed");
    expect(result.output).toContain("[output truncated:");
    expect(result.output).toContain("kept 1024 bytes");
    expect(result.output.length).toBeLessThan(2048);
  });

  it("bounds stdout and stderr independently", async () => {
    const result = await runValidation(
      nodeCommand(
        "loud-both",
        'process.stdout.write("a".repeat(5000));process.stderr.write("b".repeat(5000));',
      ),
      workdir,
      { maxOutputBytes: 100 },
    );

    expect(result.output).toContain("a".repeat(100));
    expect(result.output).toContain("b".repeat(100));
    expect(result.output).not.toContain("a".repeat(101));
    expect(result.output).not.toContain("b".repeat(101));
  });
});

describe("runValidations", () => {
  it("runs every command even when one fails", async () => {
    const results = await runValidations(
      [
        nodeCommand("boom", 'console.error("boom");process.exit(1);'),
        nodeCommand("after", 'console.log("still ran");'),
      ],
      workdir,
    );

    expect(results.map((result) => result.status)).toEqual(["failed", "passed"]);
    expect(results[1].output).toContain("still ran");
  });

  it("returns no results for no commands", async () => {
    await expect(runValidations([], workdir)).resolves.toEqual([]);
  });
});

describe("UTF-8 safety when truncating", () => {
  /**
   * The cap is a byte count, so it can land inside a multi-byte character.
   * Cutting there would decode to U+FFFD — a corruption introduced by the
   * inspector rather than present in the command's own output.
   */
  it("does not split a multi-byte character at the cap", async () => {
    // "€" is three bytes; a 10-byte cap falls inside the fourth character.
    const result = await runValidation('node -e "process.stdout.write(\'€\'.repeat(50))"', process.cwd(), {
      maxOutputBytes: 10,
    });

    const stdout = result.output.split("--- stdout ---\n")[1] ?? "";
    expect(stdout).not.toContain("\uFFFD");
    expect(stdout).toContain("€€€");
  }, 30_000);

  it("still reports the byte accounting after dropping an incomplete tail", async () => {
    const result = await runValidation('node -e "process.stdout.write(\'é\'.repeat(100))"', process.cwd(), {
      maxOutputBytes: 15,
    });

    expect(result.output).toMatch(/output truncated: kept \d+ bytes, dropped \d+ bytes/);
    expect(result.output).not.toContain("\uFFFD");
  }, 30_000);

  it("leaves invalid bytes already present in the output alone", async () => {
    // 0xff is never valid UTF-8; it came from the command, so it is reported.
    const result = await runValidation(
      'node -e "process.stdout.write(Buffer.from([0xff,0x41]))"',
      process.cwd(),
      { maxOutputBytes: 1024 },
    );

    expect(result.output).toContain("\uFFFD");
  }, 30_000);
});

describe("process lifetime after a timeout", () => {
  /**
   * Settling the promise is not the same as releasing the child's handles. A
   * descendant that escapes the process group keeps the inherited stdout pipe
   * open, and a live pipe handle keeps Node's event loop alive — so the CLI
   * used to write its report and then sit there until the stray process died.
   *
   * Measured by running it in a real child process: the assertion is that the
   * *process exits*, which cannot be observed from inside the same process.
   */
  it("releases the child's pipes so the process exits without waiting for an escaped descendant", () => {
    const workspace = mkdtempSync(join(tmpdir(), "inspector-life-"));
    try {
      const holder = join(workspace, "holder.cjs");
      writeFileSync(
        holder,
        [
          "const { spawn } = require('node:child_process');",
          "const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000);'],",
          "  { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
          "c.unref();",
          "process.exit(0);",
        ].join("\n"),
        "utf8",
      );

      const driver = join(workspace, "driver.mjs");
      writeFileSync(
        driver,
        [
          `import { runValidation } from ${JSON.stringify(pathToFileURL(VALIDATION_MODULE).href)};`,
          `await runValidation(${JSON.stringify(`node "${holder}"`)}, ${JSON.stringify(workspace)}, { timeoutMs: 2000 });`,
        ].join("\n"),
        "utf8",
      );

      const started = Date.now();
      const finished = spawnSync(process.execPath, ["--import", TSX, driver], { encoding: "utf8" });
      const elapsed = Date.now() - started;

      expect(finished.status).toBe(0);
      // The escaped descendant lives 60s. Before the fix this process waited
      // for it; now it exits shortly after the timeout plus its kill grace.
      expect(elapsed).toBeLessThan(30_000);
    } finally {
      // Best effort: the escaped descendant keeps this directory as its cwd,
      // which on Windows locks it until that process exits.
      try {
        rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // The OS reclaims the temp directory later; this is not a test failure.
      }
    }
  }, 90_000);
});
