import { spawn, type ChildProcess } from "node:child_process";
import type { ValidationResult } from "./types.js";

/** Wall-clock budget for a single validation command. */
export const DEFAULT_TIMEOUT_MS = 120_000;

/** Cap per stream, so a chatty command cannot blow up the report or a context window. */
export const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024;

/** How long a killed process tree is given to close before the result is settled anyway. */
const KILL_GRACE_MS = 5_000;

export type ValidationOptions = {
  timeoutMs?: number;
  /** Bytes retained per stream (stdout and stderr are capped independently). */
  maxOutputBytes?: number;
};

/**
 * Collects a stream, keeping at most `limit` bytes and counting what it drops so
 * truncation can be reported explicitly rather than silently.
 */
function createCapture(limit: number) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let dropped = 0;

  return {
    push(chunk: Buffer) {
      const room = Math.max(0, limit - kept);
      const slice = chunk.subarray(0, room);
      if (slice.length > 0) {
        chunks.push(slice);
        kept += slice.length;
      }
      dropped += chunk.length - slice.length;
    },
    text(): string {
      const text = Buffer.concat(chunks).toString("utf8");
      if (dropped === 0) {
        return text;
      }
      return `${text}\n[output truncated: kept ${kept} bytes, dropped ${dropped} bytes]`;
    },
  };
}

/**
 * Kills the shell *and* everything it started. `child.kill()` alone only reaches
 * the shell, which would leave the actual test runner alive after a timeout.
 */
function killTree(child: ChildProcess) {
  if (child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    // Without a listener, a failed taskkill spawn emits an unhandled 'error'
    // event, which would take down the inspector itself. Nothing useful can be
    // done about it here: the grace timer below settles the result either way.
    killer.on("error", () => {});
    return;
  }
  try {
    // Negative pid targets the process group created by `detached: true`.
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Group is already gone (ESRCH); kill the shell directly in case it is not.
    child.kill("SIGKILL");
  }
}

function section(name: string, body: string): string {
  return `--- ${name} ---\n${body.length > 0 ? body : "(empty)"}`;
}

/**
 * Runs one validation command. A command that fails, is killed, or cannot start
 * resolves with `status: "failed"` — it never rejects, so one bad command cannot
 * abort a whole review.
 */
export function runValidation(
  command: string,
  cwd: string,
  options: ValidationOptions = {},
): Promise<ValidationResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  return new Promise((resolve) => {
    const stdout = createCapture(maxOutputBytes);
    const stderr = createCapture(maxOutputBytes);
    let timedOut = false;
    let settled = false;

    // shell: true keeps arbitrary developer-supplied command lines working
    // (pipes, &&, npm scripts). The CLI caller already holds this privilege.
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Cleared on settle; `graceTimer` is only armed if the timeout fires.
    let graceTimer: NodeJS.Timeout | undefined;

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Killing the tree normally triggers 'close' immediately. It does not if
      // a grandchild escaped the process group and still holds the output pipe
      // open, so the timeout resolves the result itself rather than waiting
      // forever for a process it has already given up on.
      graceTimer = setTimeout(() => {
        settle("failed", `timed out after ${timeoutMs}ms (process tree kill did not complete)`);
      }, KILL_GRACE_MS);
      graceTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

    const settle = (status: ValidationResult["status"], detail: string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve({
        command,
        status,
        output: [detail, section("stdout", stdout.text()), section("stderr", stderr.text())].join(
          "\n",
        ),
      });
    };

    child.on("error", (error: Error) => {
      settle("failed", `command could not be started: ${error.message}`);
    });

    child.on("close", (code, signal) => {
      if (timedOut) {
        settle("failed", `timed out after ${timeoutMs}ms (process tree killed)`);
      } else if (signal) {
        settle("failed", `terminated by signal ${signal}`);
      } else if (code === 0) {
        settle("passed", "exit code 0");
      } else {
        settle("failed", `exit code ${code}`);
      }
    });
  });
}

export async function runValidations(
  commands: string[],
  cwd: string,
  options: ValidationOptions = {},
): Promise<ValidationResult[]> {
  const results: ValidationResult[] = [];
  for (const command of commands) {
    results.push(await runValidation(command, cwd, options));
  }
  return results;
}
