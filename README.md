# Repository Inspector

A TypeScript developer tool that inspects what changed in a Git repository and
writes a review report.

## What it does

- Inspects Git repository changes: added, modified, deleted, renamed and
  untracked files, compared against a base ref.
- Optionally runs validation commands (for example `npm test`) — a CLI-only
  capability, authorised by the developer who typed them.
- Produces a structured `ReviewResult`, from which every output format is
  rendered.
- Writes that result as Markdown or JSON.
- Exposes repository inspection to AI clients over MCP without an explicit
  validation-command capability.

Requires Node.js >= 20.

```bash
npm install
npm run typecheck
npm test
npm run build      # emits dist/, including the dist/cli.js binary
```

## Production interface decision

**CLI-first.** The primary user is a developer working locally or in CI.

The CLI is the trusted boundary. A developer who types `--validate "npm test"`
has authorised that command and could have run it in the same shell a moment
earlier, so the CLI grants no privilege the caller did not already hold.

MCP is intended for AI clients and deliberately has reduced capabilities. A tool
call is issued by a model whose context may contain text from the repository
being inspected, so it receives no validation- or shell-command input. Both
interfaces call the same core and render the same result type, so they cannot
disagree about what they found.

## CLI

```bash
npm run inspector -- review --repo "./path/to/my repo"
npm run inspector -- review --repo ./repo --base-ref origin/main
npm run inspector -- review --repo ./repo --validate "npm test"
npm run inspector -- review --repo ./repo --format json --out reports/review.json
npm run inspector -- --help

# or, after npm run build
node dist/cli.js review --repo ./repo
```

| Option | Meaning |
|---|---|
| `--repo <path>` | Repository to inspect. Required. Quote paths containing spaces. |
| `--base-ref <ref>` | Ref to compare against. Defaults to `origin/HEAD`, then `main`, then `master`. |
| `--format <markdown\|json>` | Output format. Default `markdown`. |
| `--out <path>` | Where to write the report. Defaults to `review-report.md`, or `review-report.json` with `--format json`, in the current directory. |
| `--validate <command>` | Shell command to run in the repository after inspection. Repeatable. |
| `--fail-on-validation` | Exit 2 if the inspection succeeded but a validation failed. Off by default. |
| `-h`, `--help` | Usage. |

Both `--flag value` and `--flag=value` are accepted. Unknown commands, unknown
options, missing option values and unsupported `--format` values are usage
errors — they never fall through to a partial run. For a value that itself
begins with `-`, use the `--flag=value` form.

The output path is checked before the review starts, so an unusable `--out` does
not surface only after a long validation has already run.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | The inspection completed and the report was written. |
| `1` | Usage error, or the inspection itself failed. |
| `2` | Only with `--fail-on-validation`: the report was written, but a validation command failed. |

**A failing validation does not abort the inspection and does not change the
exit code by default.** The report records the failure and the run completes,
the same way `git diff` reports differences with status 0 unless you ask for
`--exit-code`. Pass `--fail-on-validation` to gate CI on validation outcomes;
code 2 stays distinct from code 1 so a failed check is never confused with a
broken inspector.

Inspection failures (not a Git working tree, path missing, base ref not found)
exit 1 with a message naming the cause, without a stack trace.

## Validation behavior

Validation commands run **only** from the CLI.

- **Shell execution.** Commands run through the platform shell (`shell: true`),
  so pipes, `&&` and npm scripts work. They run with the privileges of the
  invoking shell, in the resolved repository root. They are **not sandboxed**;
  the trust model is that the developer who typed the command already had those
  privileges.
- **Sequential.** Commands run one at a time, in the order given. Every command
  runs even if an earlier one fails.
- **Failure is a result, not an error.** A non-zero exit, a command that cannot
  start, a signal, or a timeout all produce `status: "failed"` with the detail
  recorded. A validation never aborts the review.
- **Timeout.** 120 seconds per command. On expiry the process tree is killed and
  the result is recorded as failed. If a descendant escapes the kill, the result
  is settled anyway after a 5-second grace period and the inspector releases the
  child's handles so it can exit.
- **Output bounds.** stdout and stderr are captured separately and capped at
  32 KiB each. Truncation is explicit — the report states how many bytes were
  kept and dropped — and never splits a multi-byte UTF-8 character.
- **stdin is closed**, so a command cannot block waiting for input.

## Git inspection

Changes are the **net difference between the merge base and the current working
tree**, so a change that was later undone does not appear. A file added in a
commit and then deleted on disk is not reported.

| Status | Meaning |
|---|---|
| `added` | New relative to the base ref. Copies are reported as added. |
| `modified` | Content differs from the base ref. |
| `deleted` | Present in the base ref, gone now. |
| `renamed` | Carries `previousPath` alongside the new path. |
| `untracked` | On disk, not tracked by Git, not ignored. |

- **Base ref.** An explicit `--base-ref` must resolve to a commit or the run
  fails. Without one, `origin/HEAD`, then `main`, then `master` is tried. If none
  resolves, the report says so explicitly and falls back to working-tree changes
  alone rather than implying a comparison that did not happen.
- **Working tree.** Staged and unstaged changes are both included; results
  describe the repository as it is now, not a commit alone.
- **Untracked files are included by default.** They are part of what a developer
  is about to commit. Files ignored by Git are not listed.
- Paths are read NUL-delimited, so spaces, tabs and non-ASCII names survive
  intact.
- Git commands run with a 60-second timeout.

### Git inspection hardening and residual trust boundary

Several Git settings name a program for Git to run, and they can come from the
*inspected* repository's own `.git/config` — `core.fsmonitor`, for instance, is
executed by `git status`. Every Git invocation disables several known vectors
(`core.fsmonitor`, `diff.external`, external diff and textconv drivers, and the
pager) and removes repository-selecting `GIT_*` environment variables.

This is defense in depth, not a complete Git sandbox. Git may consult other
local repository configuration and attributes that invoke external helpers; for
example, a clean filter can be selected by `.gitattributes` and implemented by a
program named in local `.git/config`. Point the inspector only at repositories
whose local Git configuration is trusted. Cloned repository contents alone do
not normally transfer `.git/config`, but local configuration remains part of the
trust boundary.

## MCP

A stdio server exposing repository inspection without a validation-command
capability.

```bash
npm run mcp-server -- /path/to/repo     # or set INSPECTOR_REPO_ROOT
```

The repository root is chosen by the person starting the server: first argument,
then `INSPECTOR_REPO_ROOT`, then the working directory. The server refuses to
start if that path is not a directory.

It exposes one tool, `review_repository`. Its annotations use the SDK's
conservative side-effect values (`readOnlyHint: false`, destructive and
open-world hints true) because a locally configured Git helper may have effects
outside the inspector's control:

| Field | Type | Meaning |
|---|---|---|
| `repoPath` | optional string | Repository to inspect, relative to the pinned root. Omit for the root itself. |
| `baseRef` | optional string | Ref to compare against. Same default chain as the CLI. |

- **No explicit command capability.** The tool accepts no validation or shell
  command input. The schema is closed (`additionalProperties: false`), so a
  request carrying `validationCommands` is rejected with an explicit validation
  error rather than silently ignored. Behind the schema, the core requires an
  `allowValidation` capability that this adapter does not hold, so MCP clients
  cannot invoke `runValidations` even if the schema were widened. This does not
  sandbox Git inspection; the residual local-configuration boundary is described
  above.
- **Path confinement.** A client-supplied `repoPath` is canonicalised and must
  resolve inside the pinned root. Because Git searches *upward* for a working
  tree, the repository Git actually discovers is checked again before any
  inspection command runs — pinning a subdirectory of a repository does not grant
  access to its parent.
- **Errors are returned cleanly.** A path outside the root, a missing directory
  or an unresolvable ref comes back as an MCP tool error with `isError: true`, so
  a long-lived server survives bad requests.
- Responses are capped at 200 listed files and 32 KiB of file list, tighter than
  the CLI, because an MCP response is spent from a context window. Truncation
  happens between whole list items and is marked, and the header still reports
  the true total.

## Output

Both formats are pure renderings of the same `ReviewResult`, so they always
carry the same facts.

**Markdown** — repository, base ref (or an explicit note that none was found),
counts, the changed-file list with rename arrows, and one section per validation
marked `PASSED` or `FAILED` with its output. Validation output and filenames are
escaped so they cannot alter the structure of the report: fences are sized past
any backtick run in the payload, and control and bidirectional-formatting
characters are escaped. The file list is capped at 500 entries and 256 KiB, with
an explicit marker when truncated.

**JSON** — the `ReviewResult` serialised as-is:

```json
{
  "repositoryPath": "/abs/path/to/repo",
  "baseRef": "main",
  "changedFiles": [
    { "path": "src/new.ts", "status": "renamed", "previousPath": "src/old.ts" },
    { "path": "notes.md", "status": "untracked" }
  ],
  "validationResults": [
    { "command": "npm test", "status": "failed", "output": "exit code 1\n--- stdout ---\n…" }
  ]
}
```

No field exists only in JSON. Scripts that need to gate on validation outcomes
should read `status` here rather than parse the Markdown.

## Project layout

```text
src/core.ts         review orchestration; enforces the validation capability
src/types.ts        ReviewRequest / ReviewCapabilities / ReviewResult contracts
src/cli.ts          command-line adapter
src/cli-args.ts     CLI argument contract (flags, usage text, exit codes)
src/mcp-server.ts   MCP stdio wiring
src/mcp-tool.ts     MCP tool contract (input schema, path confinement, handler)
src/git.ts          Git inspection
src/validation.ts   validation execution
src/report.ts       renderMarkdown / renderJson
test/               119 tests across 8 files
```

Both adapters call `reviewRepository(request, capabilities)`, which returns a
structured `ReviewResult`. `renderMarkdown` and `renderJson` are pure functions
of that value, and neither adapter re-implements review logic.

## Known limitations

- Git inspection is not sandboxed. Known configuration-based execution vectors
  are disabled as defense in depth, but local `.git/config` remains trusted
  because Git may invoke other configured helpers.
- Untracked files are included, so results depend on the current working-tree
  state: two runs at the same commit can legitimately differ.
- Validations run sequentially; there is no parallel execution.
- Validation commands are not sandboxed. A deliberately daemonized descendant
  can escape process-tree cleanup and keep running after the report is written.
  The inspector's own timeout and exit stay bounded — verified at 125 s for a
  120 s budget against a descendant that lived for 300 s.
- A repository with no resolvable trunk gets working-tree-only inspection,
  reported explicitly rather than silently.
- Filenames that are not valid UTF-8 (possible on POSIX) decode lossily.
- Validation output is not scanned for secrets; whatever a command prints goes
  into the report.
- The MCP byte budget governs the file list, so a response is that budget plus a
  small fixed header and validation section.
- Copies (`C` in Git's status output) are reported as `added`; the source path is
  not recorded.

## Dependency note

`npm audit` reports five findings (three high, two moderate) in the locked
dependency graph. They are **transitive production dependencies** reached
through the `@modelcontextprotocol/sdk` chain — `npm audit --omit=dev` still
reports them, so they are not dev-only. No exploitable path has been
demonstrated in this stdio-only server; equally, no claim is made that none
exists. Resolving them requires moving the pinned SDK version, which is out of
scope for this change.

---

Submission for this assessment goes through **Security → Report a
vulnerability** on this repository; see `SECURITY.md` for what to include.
