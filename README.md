# Repository Inspector

This is a small TypeScript developer tool that inspects changes in a Git
repository, runs optional validation commands, and produces a Markdown report.
It can be used from a command line or exposed to AI clients through MCP.

## Your task

Investigate the repository and improve it as you judge best. The starter works
for a narrow happy path, but production use may expose correctness, safety,
reliability, contract, output, documentation, or testing weaknesses.

You are not expected to finish everything. We care about how you investigate,
prioritize, implement, verify, and explain a meaningful scope.

## Product decision

This tool may be used directly by developers and by AI coding agents. Decide
whether its production interface should be **CLI-first**, **MCP-first**, or
**hybrid**. Implement improvements consistent with your decision.

There is no preferred label. Explain:

- The primary user and execution environment you assumed.
- The trust boundary and allowed capabilities.
- Reliability, discoverability, latency/context, and output-size tradeoffs.
- How the interfaces you continue to advertise stay behaviorally consistent.
- What evidence would change your decision.

## Time and rules

- Maximum **90 focused minutes** within 48 hours of receiving the invitation.
- Use AI coding tools freely. Verify their work and document at least one
  suggestion you corrected or rejected.
- Work in your own repository created from this template.
- Commit as you work and complete `SUBMISSION.md` in your final commit.
- Completion is not required. Accurate scope and verification matter more than
  a large diff.

## Setup

```bash
npm install
npm run typecheck
npm test
```

## CLI

The CLI is the full-capability interface: it inspects the repository and, when
the developer explicitly asks, runs validation commands.

```bash
npm run inspector -- review --repo "./path/to/my repo"
npm run inspector -- review --repo ./path/to/repo --base-ref origin/main
npm run inspector -- review --repo ./path/to/repo --validate "npm test"
npm run inspector -- --help
```

The report is written to `review-report.md` (or `review-report.json` with
`--format json`) in the current working directory, unless `--out` says otherwise.

| Option | Meaning |
|---|---|
| `--repo <path>` | Repository to inspect. Required. Quote paths containing spaces. |
| `--base-ref <ref>` | Ref to diff `HEAD` against. Defaults to `origin/HEAD`, then `main`, then `master`. |
| `--format <markdown\|json>` | Report format. Default `markdown`. Both are real renderings of the same result. |
| `--out <path>` | Where to write the report. Defaults per format. |
| `--validate <command>` | Command to run in the repository. Repeatable. |
| `--fail-on-validation` | Exit 2 if a validation command failed. Off by default. |
| `-h`, `--help` | Usage. |

Both `--flag value` and `--flag=value` are accepted. Unknown commands, unknown
options and missing option values are usage errors — they never fall through to
a partial run.

Exit codes:

| Code | Meaning |
|---|---|
| `0` | The inspection completed and the report was written. |
| `1` | Usage error, or the inspection itself failed. |
| `2` | Only with `--fail-on-validation`: report written, but a validation failed. |

By default a validation reporting `FAILED` does **not** change the exit code —
the inspector was asked to report what happened and did so, the same way
`git diff` reports differences with status 0 unless you ask for `--exit-code`.
Pass `--fail-on-validation` to gate CI on it. Code `2` is distinct from `1` so
"your tests are red" is never confused with "the inspector broke".

## Security properties

- **MCP cannot execute commands.** Validation requires the `allowValidation`
  capability, which only the CLI holds; core rejects the request otherwise.
- **Inspection cannot execute commands either.** Several git settings name a
  program for git to run (`core.fsmonitor` is executed by `git status`) and can
  come from the *inspected* repository's own config, so every git invocation
  forces them off and scrubs repository-selecting `GIT_*` environment variables.
- **MCP paths are confined** to the operator-pinned root, canonicalised, and
  re-checked against the working tree git actually discovers — git searches
  upward, so checking the requested path alone is not enough.
- **Output is bounded** by item count *and* bytes, and validation output cannot
  break out of its Markdown fence.

## MCP

The MCP server is a **read-only subset** of the same core, for AI clients.

```bash
npm run mcp-server -- /path/to/repo     # or set INSPECTOR_REPO_ROOT
```

The repository root is chosen by the person starting the server (argument, then
`INSPECTOR_REPO_ROOT`, then the working directory), and the server refuses to
start if it is not a directory.

It exposes one tool, `review_repository`, taking an optional `repoPath`
(confined to the pinned root) and an optional `baseRef`. The input schema is
closed (`additionalProperties: false`), so a request carrying an execution
parameter such as `validationCommands` is rejected with a validation error
rather than silently ignored.

**The MCP interface cannot execute commands.** Validation is a CLI-only
capability: a developer typing `--validate "npm test"` has authorised it and
could have run the command in the same shell anyway, whereas an MCP tool call is
issued by a model whose context may contain text from the very repository being
inspected. Granting shell execution there would turn "an AI reads a repo" into
"an AI runs code from that repo". See `SUBMISSION.md` for the full reasoning.

Per-request failures (a path outside the root, a bad ref, a missing directory)
are returned as MCP tool errors, so the long-lived stdio server survives them.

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
test/               tests
```

Both adapters call `reviewRepository(request, capabilities)`, which returns a
structured `ReviewResult`; `renderMarkdown` and `renderJson` are pure functions
of that value. Neither adapter re-implements review logic, so the two interfaces
cannot drift apart in what they report.

When finished, submit via **Security → Report a vulnerability** on this
repo — see `SECURITY.md` for exactly what to include. Do not reply by email;
that submission channel is not monitored.