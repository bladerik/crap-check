# crap-check

A CRAP score gate for the functions a change touches, in JavaScript and TypeScript projects.

```
| CRAP | CC | Cov | Function | Result |
| ---: | ---: | ---: | --- | --- |
| 42.0 | 6 | 0% | `src/billing/price.ts:1` price | ✗ new: new function over 30 |
| 48.0 | 7 | 10% | `src/worker.ts:1228` detectFaces | ⚠ changed: let through |
| 13.0 | 13 | 100% | `src/results.ts:140` summarizeRun | ✓ new |

3 function(s) checked against CRAP 30: 1 failed, 1 let through.

Let through, not blocked: 1 existing function(s) over CRAP 30 that did not get more complex. Tell the user; a test is the fix.
- `src/worker.ts:1228` detectFaces: over 30 before too, not more complex

Suggested review: **billing**, 2 reviewer(s), xhigh
```

## What CRAP is

CRAP (Change Risk Anti-Patterns), by Alberto Savoia and Bob Evans, scores one function:

```
CRAP = complexity² × (1 − coverage)³ + complexity
```

`complexity` is the cyclomatic complexity, `coverage` the share of the function's lines the tests
ran. Simple code scores low whatever its tests. Complex code scores low only when it is tested.
30 is the usual limit.

## Why a gate, not a report

Most CRAP tools report the whole project, worst first. On a codebase with history that list is
mostly old code, so it cannot stop anything. crap-check scores only the functions a change adds or
modifies:

- a **new** function must score at most the threshold (30);
- a **changed** function may stay above it only if it did not get more complex than on the base
  branch, so a one-line fix in old code does not force a rewrite. It is not blocked, but listed
  under "Let through" with the reason, so nobody misses it (`strict` makes it fail too);
- a change without functions (text, markup, images) passes at once.

It also suggests how much review the change needs, from paths you configure (billing code: two
reviewers; copy changes: none).

## Install

```sh
npm install --save-dev @bladesk/crap-check
```

Requires Node 20+ and git. Your tests must write a coverage report (LCOV or istanbul JSON); vitest
needs `@vitest/coverage-v8`, jest has coverage built in.

## Configure

`crap.config.json` at the repository root:

```json
{
	"threshold": 30,
	"base": "origin/main",
	"packages": [
		{
			"root": ".",
			"test": "npx vitest related --run --coverage.enabled --coverage.reporter=lcov {files}",
			"testAll": "npx vitest run --coverage.enabled --coverage.reporter=lcov",
			"coverage": "coverage/lcov.info"
		}
	],
	"reviewTiers": [
		{ "name": "billing", "paths": ["src/billing/**"], "reviewers": 2, "effort": "xhigh" },
		{ "name": "code", "paths": ["src/**/*.ts"], "reviewers": 1, "effort": "high" }
	]
}
```

| Key | Meaning |
| --- | --- |
| `threshold` | CRAP limit for new functions. Default 30. |
| `strict` | `true`: every touched function over the threshold fails, also an old one that did not get more complex. Default `false`. |
| `base` | Branch the change is compared with. Default `origin/main`. |
| `packages[].root` | Package directory. Monorepos list one entry per package. |
| `packages[].test` | Runs the tests for the change, with coverage. `{files}` becomes the changed files, `{tests}` the test files that mention them, both relative to `root`. |
| `packages[].testFirst` | Optional quicker first run, usually `vitest run … {tests}`. What passes with its coverage passes; `test` runs only for files where something still fails. See "Which tests run". |
| `packages[].tests` | Globs of test files for `{tests}`, relative to `root`. Default `**/*.{test,spec}.*`. `{tests}` sees only the package's own tests, unless a glob starts with another folder's literal name (no `{a,b}` first): `../cli/test/**`, or `packages/cli/test/**` for the root package. |
| `packages[].threshold` | CRAP limit for the files of this package, instead of the global one. |
| `packages[].testsDepth` | `{tests}` in `test` (`testFirst` always uses 1): 1 = tests that mention a changed module; 2 (default) = also tests of modules that mention it. |
| `packages[].testAll` | Runs the whole suite with coverage, for `baseline` and `--all`. |
| `packages[].coverage` | The report the test command writes (`lcov.info` or `coverage-final.json`), relative to `root`. |
| `concurrency` | Packages whose tests run at the same time. Default 1: a test runner usually takes every core already, and suites may share a port or a database. Try 2 when the packages are independent. |
| `include`, `exclude` | Globs of source files. `exclude` adds to the defaults (tests, `node_modules`, builds, `.d.ts`, generated folders, `*.config.*`); set `excludeDefaults: false` to replace them. |
| `reviewTiers` | Most demanding first; the first tier with a path matching any changed file is suggested. Every changed file counts, also one that is not scored (tests, `*.config.*`, workflows, text), so name what needs a review: `src/**/!(*.test).ts` leaves the tests out. |

Only files inside a configured package are scored: a file without a test command could only
count as untested.

Use `{tests}` instead of the runner's own "related tests" when one module imports everything (a
generated API, for example) and "related" would run the whole suite. It finds test files by the
changed module's file name, also one module away (`testsDepth`).

Test commands with jest and ts-jest need source maps (`tsconfig: { sourceMap: true }` in the
ts-jest options), or coverage points at the lines of the compiled output. crap-check warns when a
report's lines do not match the source.

Check that the runner's own `include` covers the test files `{tests}` passes: vitest silently skips
a file outside it (a `scripts/` folder, for example), and the code it tests counts as untested.

### More than one test runner

Give each runner its own package entry; a file belongs to the entry with the longest matching
`root`. Tests under `node --test` for `scripts/`, vitest for the rest:

```json
"packages": [
	{ "root": ".", "test": "npx vitest related --run --coverage.enabled --coverage.reporter=lcov {files}", "coverage": "coverage/lcov.info" },
	{
		"root": "scripts",
		"tests": ["**/*.test.mjs"],
		"test": "mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info {tests}",
		"coverage": "coverage/lcov.info"
	}
]
```

With `node --test`:

- The folder of its report must exist, hence `mkdir -p`.
- Code that a test runs in a child process (`spawn` or `execFile` of a CLI) is in the report too, so
  tests of a command line count.
- Name files or a quoted glob (`'test/*.test.mjs'`, Node 21+), not a folder: `node --test test/`
  fails with "Cannot find module" from Node 22 on.

### Svelte, Vue and Astro

Component files are scored when `include` names them. `include` replaces the default, so keep the
other extensions:

```json
"include": ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "**/*.svelte"]
```

The functions in the `<script>` blocks of `.svelte`, `.vue` and `.astro` files, and in the Astro
frontmatter, are then scored as TypeScript, on their original lines. The tests must import the
components, and the coverage report must contain them, with the lines of the component file: vitest
does both through the framework's plugin.

Not scored: expressions, event handlers and snippets in the template, and statements outside a
function (most frontmatter). Move such logic into a function.

Without it in `include`, the report says in one line in how many component files the change touched
functions that are not scored.

### What it cannot see

- **Code tested only in a browser.** Coverage comes from the test process. Code that runs inside a
  headless browser (rendering through Playwright or Puppeteer) counts as untested even when a test
  exercises it. Test the logic directly, or collect the browser's coverage into the report.
- **Templates of component files.** See "Svelte, Vue and Astro" for what is scored.
- **Functions above the threshold in complexity.** With full coverage CRAP equals complexity, so a
  new function with complexity over 30 cannot pass, and a changed one fails when it gets more
  complex. Split it.

## Use

```sh
npx crap-check            # check the change against the base branch; exit 1 on a failure
npx crap-check --all      # the worst functions of the whole project, like a classic CRAP report
npx crap-check --all --fail-over 30   # every function over 30; exit 1 when there is one
npx crap-check baseline   # store the CRAP of every function at HEAD (run on the base branch)
```

| Option | |
| --- | --- |
| `--base <ref>` | Compare with another branch. |
| `--ref <commit>` | Judge this commit instead of the working tree (what a pre-push hook needs). Config comes from that commit too. Tests run on the working tree, so uncommitted files in the checked packages (untracked included; docs and the coverage report aside) stop the check with exit 2. |
| `--strict` | Like `"strict": true` in the config. |
| `--no-run` | Do not run tests; read the coverage reports already on disk. |
| `--no-cache` | Run the tests even when the same code was checked before (see "Checking the same code twice"). |
| `--json` | JSON instead of the Markdown table. |
| `--baseline <file>` | Use this baseline file instead of the cached one. |
| `--output <file>` | Where `baseline` writes (default: the cache). |
| `--limit <n>` | Rows for `--all` (default 20). |
| `--fail-over <n>` | With `--all`: list every function over CRAP n, without a row limit, and exit 1 when there is one. |
| `--config <file>` | Another config file. |

Exit codes: `0` passed, `1` a function failed, `2` no verdict: crap-check could not run, or a
package's tests wrote no coverage report. A failure in a measured package wins: `1`.

Tests run only where coverage could change a verdict (see "Which tests run"), so a copy edit, a
simple function or an old function that did not get more complex costs no test run.
Failing tests do not stop the check: it gates CRAP, not tests. They show up as a warning and their
partial coverage counts. Tests that do not start at all (missing dependencies or coverage provider)
write no report: those functions show `? not measured` instead of a guessed 0%, and the check exits
2 (or 1 when another function failed) until the setup is fixed. `--all` leaves such packages out and
`baseline` writes nothing; both exit 2 (`--all --fail-over` exits 1 when a measured function is over).

To judge an older commit with a config it does not have yet, check the commit out, put the config
in the working tree and run `crap-check --base <its parent>` (without `--ref`).

### Which tests run

Coverage only lowers CRAP, and with no coverage CRAP is complexity² + complexity. So before running
anything, crap-check judges the change at 0% coverage:

- A function that passes at 0% passes at any coverage: complexity 5 or less at threshold 30.
- A new function, or a changed one that got more complex, with complexity over the threshold fails at
  any coverage.
- A changed function that did not get more complex cannot fail: coverage only decides whether it
  is let through. (With `strict` it can, so it needs its tests like a new one.)

Tests run only for files with a function in between: complexity 6 to 30, new or more complex.
Coverage from every package's last report adds up: a function another package's tests execute counts
as tested, in the first run too, and `--no-run` right after a check reads the same reports. A package whose tests write no report leaves only those in-between functions "not measured",
unless another package's tests cover them enough to pass. The
table shows `–` for functions decided without tests and says so. A changed function that did not get
more complex is then shown as passing, "not measured (it cannot fail)", not as let through: whether it
lacks tests is only known from a full run (`--no-run` after the whole suite, as in CI, measures every
touched function).

With `testFirst`, those files first get the narrow run. Fewer tests can only mean less coverage, so a
function that passes with it passes for sure; `test` (the runner's "related tests") runs only for the
files where something still fails, and its coverage decides. Any subset works, so make it much cheaper
than `test`, or a change that still fails pays for both: take the tests that name the changed module
(`{tests}`) and leave out slow browser or render tests
through the package's `tests` globs, for example `["**/!(*-stage|*-e2e).test.ts"]`. A test suite where most modules import
each other makes "related" close to the whole suite; `testFirst` over `{tests}` keeps most checks to a
few test files:

```json
{
	"root": ".",
	"testFirst": "npx vitest run --coverage.enabled --coverage.reporter=lcov {tests}",
	"test": "npx vitest related --run --coverage.enabled --coverage.reporter=lcov {files}",
	"coverage": "coverage/lcov.info"
}
```

### Making it faster

Nearly all the time of a check is the test run. What helps, best first:

1. `testFirst` over `{tests}`, so that most changes run a few test files.
2. Coverage only for files the tests load. Vitest 3 otherwise transforms every source file of the
   package for the report: with a thousand of them that can take longer than the tests. Add
   `--coverage.all=false` to the test commands (vitest 4 works like that by default). A file missing
   from the report counts as untested, so no verdict changes. To narrow it further set
   `coverage.include`; its entries are globs, so escape paths with `[id]` or `(group)`.
3. `"concurrency": 2` when changes often touch several packages with independent tests.

### Checking the same code twice

A check that ran tests stores its verdict in the repository's git directory. The next check of the
same code, usually the pre-push hook after a run by hand, prints that report at once and says so:
"Same code checked 4 minutes ago". Nothing is reused unless all of this is the same:

- the committed files (a working tree with any uncommitted or untracked file runs the tests), the
  merge base, the config and the baseline;
- the crap-check and Node versions, `NODE_ENV`, `NODE_OPTIONS`, and what the package manager last
  installed;
- the checkout, and the last two hours.

What it cannot see is everything else a test may read: ignored files such as `.env`, a database, a
service. After such a change use `--no-cache`. A check without a full verdict, or one that failed
beside a warning such as failing tests, is never reused. The newest 20 verdicts are kept.

### Changed functions and the baseline

A changed function over the threshold fails only when its complexity rose. Complexity, not CRAP:
the check measures coverage with the tests related to the change, while a full run measures it with
the whole suite, so the two CRAP values are not comparable. When the baseline knows the function,
"Let through" says whether it was already over the limit, or was under it and lost coverage (or the
related tests miss it).

`crap-check baseline` stores the CRAP of every function at a commit (run it on a checkout of the
base branch). It lives in the repository's git directory, shared by all worktrees, keyed by
commit, and the report then shows `base → now` for changed functions. In CI, build it in the same
job from a worktree of the base branch and pass it with `--baseline` (see below).

### Git hook

The hook must judge what is pushed, not the working tree, so it passes each pushed commit as
`--ref`:

```sh
#!/bin/sh
# .githooks/pre-push. Emergency only: CRAP_CHECK_SKIP=1 git push
[ "${CRAP_CHECK_SKIP:-}" = "1" ] && exit 0
if [ -x node_modules/.bin/crap-check ]; then run="node_modules/.bin/crap-check"
elif command -v crap-check >/dev/null 2>&1; then run="crap-check"
elif [ "${CRAP_CHECK_REQUIRED:-}" = "1" ]; then
	echo "crap-check is not installed: install the dependencies, then push again." >&2; exit 1
else echo "crap-check is not installed; skipping the CRAP check." >&2; exit 0
fi
head=$(git rev-parse HEAD)
status=0
checked=""
while read -r local_ref local_sha remote_ref remote_sha; do
	case "$remote_ref" in refs/tags/*) continue ;; esac # a tag points at code a branch push judges
	case "$local_sha" in *[!0]*) ;; *) continue ;; esac # branch deletion
	case " $checked " in *" $local_sha "*) continue ;; esac
	checked="$checked $local_sha"
	if [ "$local_sha" != "$head" ]; then
		# Its tests would run on the checked-out branch and lend it the wrong coverage.
		echo "crap-check: $local_ref is not checked out; push it from its own checkout or worktree." >&2
		status=1
		continue
	fi
	$run --ref "$local_sha" || status=$?
done
exit $status
```

The repository's own `devDependency` wins over a global install, so everyone runs the pinned version.

A fresh clone or worktree has no `node_modules`, so there the hook skips the check with a message. Set
`CRAP_CHECK_REQUIRED=1` in the environment of whoever must not push unchecked (a coding agent, for
example) and the hook refuses instead.

```sh
chmod +x .githooks/pre-push && git config core.hooksPath .githooks
```

### GitHub Actions

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- name: Baseline on the base branch
  run: |
    git worktree add ../base "origin/${{ github.base_ref }}"
    cd ../base && npm ci && npx crap-check baseline --output "$RUNNER_TEMP/crap-baseline.json"
- run: npm ci
- name: Check the change
  shell: bash -o pipefail {0}
  run: npx crap-check --base "origin/${{ github.base_ref }}" --baseline "$RUNNER_TEMP/crap-baseline.json" | tee -a "$GITHUB_STEP_SUMMARY"
```

With pnpm, replace the install and `npx` steps (`packageManager` in `package.json` sets the pnpm
version):

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: pnpm/action-setup@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
    cache: pnpm
- name: Baseline on the base branch
  run: |
    git worktree add ../base "origin/${{ github.base_ref }}"
    cd ../base && pnpm install --frozen-lockfile && pnpm exec crap-check baseline --output "$RUNNER_TEMP/crap-baseline.json"
- run: pnpm install --frozen-lockfile
- name: Check the change
  shell: bash -o pipefail {0}
  run: pnpm exec crap-check --base "origin/${{ github.base_ref }}" --baseline "$RUNNER_TEMP/crap-baseline.json" | tee -a "$GITHUB_STEP_SUMMARY"
```

## How it measures

- **Functions:** declarations, expressions, arrows, methods, accessors and constructors, read with
  the TypeScript compiler from `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, and from the
  scripts of `.svelte`, `.vue` and `.astro` files. Names are qualified:
  `outer/inner`, `Class.method`, `object.property`, `mutation.handler`; a function passed to a call
  is named after the call and its other arguments (`app.get('/orders', <callback>)`,
  `useEffect(<callback>, [id])`), a function assigned to something after it (`script.onerror`), and
  repeated names get `#2`, `#3` in source order.
- **Complexity:** 1 plus each `if`, `?:`, `case`, loop, `catch`, `&&`, `||`, `??`, `&&=`, `||=` and
  `??=`. Branches of a nested function count for that function.
- **Coverage:** the instrumented lines inside the function that ran, without the body of nested
  functions, and without its own first or last line when other code shares it (`app.get('/x', (req)
  => {` runs when the module loads, whether or not the handler ever does). A function missing from
  the report is untested. A function on one line, or with only shared lines, can look run just
  because its module loaded: when the report has function records (LCOV `FN`/`FNDA`, istanbul
  `fnMap`), one that says it was never called makes it 0%. Vitest's V8 reports leave out anonymous
  arrow functions, so a never-called one-line arrow on the same line as a called function (a
  returned `() => x => …`) still looks run there.
- **Changed:** a function containing an added or modified line. It is paired with its base version
  in the same file by an identical body first, then by name when no function of that name was added
  or removed, then by the most similar body (at least half of the identifiers shared, best pairs
  first). Callbacks pair by what they are a callback of, so changing a hook's deps or a route's path
  along with the body keeps them paired.
  An unpaired function with the identical body of a removed one moved (renamed, or to another
  changed file); each removed function moves once, so a copy is new. Names and complexity on base
  always come from the base source; the baseline only adds the base CRAP shown in the table.
- **Git:** diffs ignore the user's diff settings (external diff, textconv, prefixes, path quoting),
  and file names with spaces, tabs or non-ASCII characters are read correctly.

## Releasing

Bump `version` in `package.json`, rebuild (`pnpm build`), commit, then publish a GitHub release
tagged `v<version>`. The `release` workflow tests and stages the package on npm with provenance,
through npm trusted publishing (no token). It goes live once a maintainer approves it with 2FA on
npmjs.com (Staged Packages) or with `npm stage approve <stage-id>`.

## Credits

The metric is by Alberto Savoia and Bob Evans (crap4j, 2007). Robert C. Martin's
[crap4clj](https://github.com/unclebob/crap4clj), [crap4go](https://github.com/unclebob/crap4go)
and [crap4java](https://github.com/unclebob/crap4java) brought it back. The baseline comparison and
the recognition of moved functions follow ideas from
[crap4ts](https://github.com/danibram/crap4ts).

## License

MIT
