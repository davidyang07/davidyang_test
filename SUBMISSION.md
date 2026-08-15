# Submission

## What did you investigate first, and why?

I started from the trust boundary and the failure paths, not from features. The
starter's happy path already worked; what a reviewer needs to know is what
happens when a caller is untrusted, a command fails, or a repository is not
shaped like the demo.

I also avoided recording findings from reading alone. Each behavioural item
below was reproduced against the untouched starter using a fixture repository
built for the purpose (rename, Unicode filename, filename with a space,
deletion, untracked file, and a repository path containing a space). The one
exception is noted where it occurs: the absence of a validation timeout was
established by reading the code rather than by hanging a command.

That discipline changed my priorities twice:

- The MCP tool declared `repo_path` in its schema but the handler read
  `input.repoPath`, and the schema shipped `additionalProperties: false`, so no
  conforming client could supply the parameter. I expected this to throw. It does
  not: `cwd: undefined` silently inherits the server's own directory. Driving the
  server over raw JSON-RPC, a request for `C:/definitely/not/a/repo` returned a
  **successful** report titled `# Review Report: undefined` describing an
  entirely different repository. A confident wrong answer is worse than a crash,
  and this became the top finding.
- The `--repo` value was truncated at the first space (`.split(" ")[0]`). I
  expected "no such directory". The actual symptom is `spawnSync git ENOENT`,
  which reads as "git is not installed" and sends the user to the wrong
  subsystem entirely.

The other high-value initial findings:

- MCP accepted `validationCommands` and executed them — arbitrary shell
  execution reachable by a model, confirmed by a JSON-RPC `tools/call` returning
  the command's stdout.
- A failing validation aborted the whole run: `--validate "exit 3"` produced a
  stack trace and **no report at all**. The `status: "failed"` branch of the
  result type was unreachable code.
- Validation had no output bounds: ~2 MB of output aborted the run with
  `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, which `npm test` clears routinely on a
  real repository. It also passed no `timeout` option, so a hanging command would
  hang the tool indefinitely — established by reading, not by reproduction, and
  the reason a timeout was in scope.
- Validation output was interpolated between bare ``` fences, so a command
  printing a fence escaped it and injected headings and fabricated content into
  the report — which is then read by AI clients or pasted into pull requests.
- Git parsing was wrong for cases every real repository has: renames became
  `modified` with a literal `old\tnew` path, non-ASCII names appeared as
  `"caf\303\251.txt"`, and untracked files were never collected despite
  `"untracked"` being a declared status.
- `--format` was declared, threaded through the request type, and never read.
  `--format json` silently emitted Markdown.

The starter's green CI was itself a finding: one test over one pure function,
with five of seven source files uncovered. That is what allowed all of the above
to ship, and it is why regression tests were in scope rather than optional.

## What did you choose to implement or fix?

Ordered so each step left the tree green, and grouped by theme rather than file.

1. **Structured result and a shared core contract.** `reviewRepository()`
   returned pre-rendered Markdown, which is the root cause of several symptoms:
   JSON was impossible, MCP had to consume Markdown, and the trust boundary
   lived in adapter convention. Core now returns a `ReviewResult` and takes an
   explicit `ReviewCapabilities` argument. Rendering moved out.
2. **Validation reliability and bounded execution.** Rewritten around `spawn`: a
   non-zero exit, an unstartable command, a signal, or a timeout all resolve as
   `status: "failed"` instead of rejecting. stdout and stderr are captured
   separately, capped at 32 KiB each with explicit truncation accounting, a
   120 s per-command timeout kills the process tree, and stdin is closed.
3. **CLI-first MCP capability boundary.** The parameter binding was fixed, the
   `any`-typed handler replaced, the schema closed with `.strict()`, and explicit
   validation commands made unreachable from MCP — not by omission, but because
   core rejects them without the `allowValidation` capability the MCP adapter does
   not hold. Client paths are confined to an operator-pinned root.
4. **Robust Git change detection.** NUL-delimited parsing, correct rename
   handling (including the field-order difference between `git diff -z` and
   `git status -z`), verbatim Unicode and whitespace, untracked files, repository
   and base-ref validation with actionable errors, and a base-ref chain of
   `origin/HEAD` → `main` → `master` rather than a hardcoded guess.
5. **Explicit CLI and output contracts.** Argument parsing that rejects unknown
   options, missing values and unsupported formats instead of running partially;
   `--out`; `--help`; `--format json` genuinely implemented; and a documented
   exit-code contract.
6. **Rendering safety and consistency.** Fences sized past any backtick run in
   the payload; control and bidirectional-formatting characters escaped in
   filenames; bounded output by item count and bytes; and Markdown and JSON as
   pure functions of one `ReviewResult`, so they cannot disagree.
7. **Regression, integration and security tests.** From 1 test to 119 across 8
   files, including end-to-end CLI tests that observe exit codes as a caller
   would, and a security suite covering the trust boundary.
8. **Build correctness.** `package.json` declared `bin: ./dist/cli.js`, a path
   `tsc` never produced because the build also compiled `test/`. A build-only
   tsconfig restores the declared path and ships no tests.

Two changes came from the security work after the first integration: every Git
invocation now disables several known configuration-based execution vectors
(`core.fsmonitor` is executed by `git status`) and scrubs repository-selecting
`GIT_*` variables; and MCP re-checks the repository Git actually discovers,
because Git searches upward and pinning a subdirectory otherwise resolved to the
parent repository. The Git settings are defense in depth rather than a complete
sandbox: local `.git/config` remains part of the trust boundary because Git may
consult other configuration and attributes that invoke external helpers.

## What did you intentionally not do?

- **No Docker, container, or complete Git sandbox.** The capability gate prevents
  MCP clients from explicitly requesting validation commands, and known Git
  helper vectors are disabled as defense in depth. Git can still consult trusted
  local repository configuration, so the inspector should be pointed only at
  repositories whose local `.git/config` is trusted.
- **No command authorization or policy framework.** The CLI caller is trusted,
  while MCP is default-deny for the explicit validation-command capability. A
  policy engine would be speculative machinery for a capability that is not
  exposed there.
- **No plugin or configuration architecture.** No requirement called for it, and
  it would add a format to version, validate and document.
- **No concurrent validation scheduler.** Sequential execution is deterministic,
  keeps output attributable to a command, and bounds total resource use.
  Concurrency would trade that for speed nobody asked for.
- **No shell escaping of CLI validation commands.** Escaping protects nothing
  against a caller who could have typed the command in the same shell a second
  earlier, while breaking `npm test -- --reporter=json` and `lint && test`.
- **No broad dependency upgrade.** Out of scope for this change and unrelated to
  the code under review.
- **No attempt to guarantee cleanup of deliberately daemonized descendants.** A
  process that double-forks to escape its group cannot be reliably reaped
  without OS-level job control. What is guaranteed instead is the property that
  actually matters: the inspector's own timeout and exit stay bounded regardless.

## Interface decision

- **Decision: CLI-first.**

- **Primary user and execution environment:** a developer running the inspector
  on a workstation or in CI, against a repository they already have checked out,
  in a shell they already control.

- **Trust boundary and allowed capabilities:** the explicit validation shell
  capability is available only to the CLI. A developer typing `--validate "npm
  test"` has performed an authorization act and gains no privilege they did not
  already hold. An MCP tool call is issued by a model whose context may include
  text from the repository being inspected, so its schema exposes no validation
  or shell-command input, and core prevents that adapter from invoking
  `runValidations`. Git inspection separately applies defense-in-depth settings
  for known helper vectors, but is not a sandbox; local `.git/config` remains
  trusted. Both interfaces share the same core and result type.

- **Reliability, discoverability, latency/context, and output tradeoffs:** the
  CLI has explicit flags, actionable errors, a documented exit-code contract and
  filesystem output that CI can persist and inspect. MCP is far easier for an
  agent to discover — one tool, a two-field schema, no argv conventions — but is
  deliberately narrower in capability, and an agent loses one-call "review and
  run the tests". MCP responses are spent from a context window, so its output is
  capped harder than the CLI's (200 files / 32 KiB versus 500 / 256 KiB), with
  truncation marked between whole list items and the header still reporting the
  true total. The CLI can afford full output because it writes to a file.

- **How supported interfaces remain consistent:** consistency is structural
  rather than maintained by discipline. One core entry point; adapters do
  argument mapping and rendering only; Markdown and JSON are pure functions of
  the same `ReviewResult`; and the difference between the interfaces is expressed
  as an explicit capabilities argument, so "what MCP cannot do" is data rather
  than duplicated code. A test renders both formats from one result and compares
  the facts.

- **Evidence that would change this decision:** measured usage showing AI clients
  are the dominant users *and* a way to run validation under an externally
  enforced capability or sandbox model that we do not have to build. Both
  conditions matter: agent dominance alone would argue for better MCP inspection,
  not for handing execution to a model. If validation also turned out to need
  per-repository configuration, an operator-supplied allowlist would become
  cheap and shift the calculus toward hybrid.

## How did you use an AI coding agent?

A lead Claude Code session performed the initial audit, the architecture and
trust-boundary decision, integration, and documentation.

Three further Claude Code sessions then worked concurrently in isolated Git
worktrees with scoped file ownership, to keep their diffs from colliding:

- validation reliability and bounded execution (`ai/validation`)
- Git correctness (`ai/git`)
- CLI and MCP contracts (`ai/interface`)

The lead inspected each branch before merging rather than merging on green CI,
and merged them one at a time with typecheck and tests after each. Ownership
discipline held: all three merged without conflicts.

Codex was then used as an independent adversarial reviewer of the merged
implementation. Its findings were **reproduced first and triaged as ACCEPT /
PARTIALLY ACCEPT / REJECT**, not implemented on receipt. Every critical and high
finding reproduced and was accepted; one medium was accepted only in part (the
exit-code default, below); one high was accepted as factually correct but
deliberately deferred; and the rejections were among the low-severity items,
where I declined a dependency refresh, cosmetic whitespace handling, and rewrites
of tests it considered weak but passing.

The same scepticism applied to my own hypotheses. Reviewing the Git branch I
predicted that an unstaged rename would reach an unhandled status code and
desynchronise the parser. Before changing working code I checked what Git
actually emits — an unstaged rename appears as ` D old` plus `?? new`, never a
working-tree-column `R` — so the specialist's parsing was correct and I left it
alone. The check cost one command; the "fix" would have added a wrong branch and
a misleading test.

AI output was verified by exercising the built artifacts end to end rather than
trusting the unit suite, and — for the security and reliability fixes
specifically — by reverting each fix to confirm its regression test actually
fails without it.

## Where did you check, correct, or reject an AI suggestion? (required)

**Primary example: validation timeout and process lifetime.**

During integration I found that the timeout killed the process tree but did not
settle the result if `close` never fired, so I added a grace period after the
kill and described the timeout as now being "a guarantee rather than a best
effort". That was my own reasoning, and it was wrong.

The independent review challenged the assumption: settling a promise is not the
same as releasing a process handle. A descendant that escapes the process group
still holds the inherited stdout pipe, and a live pipe handle keeps Node's event
loop alive.

I reproduced it outside the test suite, with a validation command that spawns a
detached child inheriting stdout and then exits immediately so the holder is
orphaned. With a 2 s timeout the promise settled at **7.0 s** exactly as
designed — and the process did not reach `beforeExit` until **20.1 s**, sitting
there long after the report had been written. My fix had addressed the symptom
visible from inside the promise and missed the one only visible from outside the
process.

Corrected by destroying the captured streams, removing their listeners and
unref-ing the child on settle. Same measurement afterwards: exit at 7.07 s. End
to end through the built CLI, with the default 120 s timeout and a descendant
alive for 300 s, the process exits at **125 s** — 175 s before its descendant
dies.

The regression test spawns the code in a **real child process** and asserts that
process exits, because process lifetime is not observable from inside the same
process — an in-process promise assertion would have passed against the broken
version. I confirmed the test actually discriminates by reverting the fix: the
validation test file then takes 65 s and reports that test as failing, against
12.7 s and passing with the fix in place.

Two smaller corrections, both of my own claims:

- I had described the five `npm audit` findings as "dev-only". `npm audit
  --omit=dev` still reports all five, so they are transitive **production**
  dependencies of the MCP SDK. The characterization was wrong and is corrected
  in the README.
- I named a security test "does not disclose the parent repository's path" while
  it only asserted that filenames were absent. When a subdirectory of a
  repository is pinned, the parent path is a prefix of the pin and cannot be
  withheld, so the test name overclaimed what it proved. Renamed to what it
  actually verifies, and the error message tightened to stop naming the
  discovered repository.

I also rejected a suggestion: shell-escaping CLI validation commands as a
security improvement. At that boundary it is theatre — it protects nothing
against a caller who already holds the capability, and breaks legitimate command
lines. The real boundary is who is asking, which is why the capability gate lives
in core.

## Commands used to verify the result, with outcomes

Final clean run from scratch:

```
npm ci             → OK (5 audit findings, unchanged)
npm run typecheck  → exit 0
npm test           → Test Files 8 passed (8) | Tests 119 passed (119)
npm run build      → exit 0
npm test           → Test Files 8 passed (8) | Tests 119 passed (119)
```

The test count is identical before and after the build, confirming `dist/`
contains no compiled tests to be discovered twice. `git status` reports a clean
working tree.

Beyond the unit suite, behaviour was verified against the **built artifacts** —
`dist/cli.js` and `dist/mcp-server.js` — using throwaway Git repositories created
outside this repository and deleted afterwards. Ground truth for change detection
came from Git itself (`git diff --name-status $(git merge-base main HEAD)` and
`git ls-files --others --exclude-standard`), not from the tool.

- All 21 requested CLI scenarios passed, recorded as 25 rows because several
  were split into sub-cases (invalid repository versus nonexistent path;
  unsupported `--format`; the three `--fail-on-validation` states), plus 3
  further CLI checks (a `master`-default repository, a repository with no
  resolvable trunk, and Markdown containment against a payload trying to forge
  report structure).
- All 8 requested MCP scenarios passed, recorded as 11 rows.
- Markdown and JSON were rendered from the same fixture, parsed back, and
  compared as fact sets — identical with and without validations.

Two measurements worth stating because a unit test cannot demonstrate them:
a validation timeout returned at 121 s against a 120 s budget with a 300 s child,
and the escaped-descendant case exited at 125 s rather than waiting for a
descendant alive to 300 s.

For the security fixes I ran a **control experiment** first, so the negative
results mean something: a repository configured with `core.fsmonitor` does run
its hook under plain `git status`, and does not run it during inspection. This
proves that specific override, not a universal property of Git configuration.

**A real defect was found during that manual pass**, not by the test suite:
`--out` was validated *after* the review, so
`--validate "npm test" --out reports/review.md` with no `reports/` directory ran
the full suite, discarded the result and reported `ENOENT` in its place — and
with `--fail-on-validation` the write failure (1) masked the validation outcome
(2). Fixed by checking the cheap, certain cases before any work starts, with
three regression tests, one of which asserts the validation command never ran by
checking for a marker file it would otherwise have written. Two of the three fail
with the check disabled (the third covers the success path); re-verified manually
against a rebuilt `dist/`.

## A blocker you hit and how you approached it

Process lifetime across subprocess trees, and specifically how to *verify* it.

Killing a validation command is not one problem but several: the CLI spawns a
shell, the shell spawns the real tool, and that tool may spawn more. `child.kill()`
reaches only the shell. POSIX and Windows need different mechanisms — a negative
PID against a process group created with `detached`, versus `taskkill /t /f`. On
top of that, a `taskkill` spawn with no `error` listener would emit an unhandled
`'error'` event, which in Node terminates the process — a crash reachable only
while handling a timeout. I fixed that by inspection rather than by observing it
in the wild.

The part that actually blocked me was verification. The in-process assertions
covering the timeout all passed against code that was later shown to be broken,
because the promise settled correctly while the process stayed alive. The
resolution was to stop asserting from inside: reproduce with a validation that
deliberately orphans a process
holding the inherited stdout pipe, and measure wall-clock time to `beforeExit`
in a separate process. That is what exposed the 20.1 s hang behind a 7.0 s
"successful" timeout, and it is why the regression test spawns a real child
process and asserts on its exit rather than on a resolved promise.

## Known limitations and the next three things you would do

Current limitations:

- Git inspection is not a sandbox. It disables several known configuration-based
  execution vectors, but Git may consult other local repository configuration
  and attributes that invoke external helpers. Repositories' local `.git/config`
  must therefore be trusted; cloned contents alone do not normally transfer it.
- Untracked files are included by default, so results depend on the current
  working-tree state: two runs at the same commit can legitimately differ. This
  is a deliberate product choice — an untracked file is the change most likely to
  be unfinished — but it is a real caveat for reproducibility.
- Validations run sequentially; there is no parallel execution.
- A deliberately daemonized descendant cannot be guaranteed to be terminated.
  The inspector's own timeout and exit remain bounded, which is verified, but a
  stray process can outlive the run.
- Filenames that are not valid UTF-8, which are possible on POSIX, decode
  lossily.
- The report has bounded components but is not intended as a transport for
  arbitrarily large repositories; the MCP byte budget governs the file list, so a
  response is that budget plus a small fixed remainder.
- Validation output is not scanned for secrets; whatever a command prints goes
  into the report.
- Five `npm audit` findings remain, in transitive **production** dependencies
  reached through the MCP SDK chain. No reachable exploit path has been
  demonstrated in this stdio-only server, and equally no claim is made that none
  exists; resolving them requires moving the pinned SDK version.

The next three things I would do:

1. If agent-triggered validation were ever wanted, run it under an externally
   enforced capability or sandbox model rather than relaxing the current gate.
   The gate is one checked boundary in core, so the change would be where the
   execution happens, not how the interfaces are shaped.
2. Streaming or pagination for very large repositories, with explicit
   file-count and size limits in the result rather than only in the rendering, so
   callers can page instead of receiving a truncated list.
3. Stronger cross-platform process integration testing — the Windows and POSIX
   kill paths differ and only one runs on any given CI machine — together with
   byte-accurate handling of non-UTF-8 filenames.

## Approximate focused-work time

- Start: Aug 14th, 2:30PM
- Finish: Aug 14th, 4:00PM

- Note: Work was interrupted by a high-priority task and resumed later; total
  focused assessment time remained under 90 minutes.
