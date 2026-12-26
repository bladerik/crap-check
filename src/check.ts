/** The check itself: which functions the change touches, which tests to run for them, the verdict. */
import path from 'node:path';
import picomatch from 'picomatch';
import { checkChange, parseChange, scoredChanges, type CheckInput, type CheckResult } from './analyze.js';
import type { Options } from './args.js';
import { baselinePath, readBaseline } from './baseline.js';
import { collectCoverage } from './collect.js';
import { needsCoverage, type Verdict } from './compare.js';
import { CONFIG_FILE, packageFor, type Config } from './config.js';
import type { LineCoverage } from './coverage.js';
import { changedFiles, filesAt, gitCommonDir, mergeBase, uncommittedFiles, type FileChange } from './git.js';
import { jsonReport, markdownReport } from './report.js';
import { workingTree, type WorkingTree } from './workingTree.js';

/**
 * With `--ref`, sources and config come from that commit but tests run on the working tree.
 * Uncommitted code in the packages being checked (a test not yet committed, for example) would lend
 * the commit coverage it does not have, so refuse.
 */
function assertCommitted(root: string, config: Config, options: Options, sources: string[]): void {
	const ref = options.ref;
	if (!ref) return;
	const roots = [...new Set(sources.flatMap((file) => packageFor(config, file)?.root ?? []))];
	// Sources, tests and fixtures all shape coverage; notes, docs and the config (read from the ref) cannot.
	const isDoc = picomatch(['**/*.{md,mdx,txt}'], { dot: true });
	const configFile = path.relative(root, path.resolve(root, options.config ?? CONFIG_FILE));
	const isReport = coverageOutput(config);
	const dirty = uncommittedFiles(root, ref, roots).filter((file) => !isDoc(file) && file !== configFile && !isReport(file));
	if (dirty.length === 0) return;
	const listed = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? ', …' : '');
	throw new Error(`uncommitted changes in ${roots.join(', ')} (${listed}): commit or stash them first; the tests run on the working tree`);
}

/**
 * The coverage reports the check itself writes (and, when a report sits in its own folder, that
 * folder): left over from the last run, they must not stop the next one. Paths are repo-relative.
 */
export function coverageOutput(config: Config): (file: string) => boolean {
	const outputs = config.packages.map((pkg) => {
		const report = path.posix.normalize(path.posix.join(pkg.root, pkg.coverage));
		const folder = path.posix.dirname(report);
		return { report, folder: folder === path.posix.normalize(pkg.root) ? undefined : `${folder}/` };
	});
	return (file) => outputs.some(({ report, folder }) => file === report || (folder !== undefined && file.startsWith(folder)));
}

type Measurement = Pick<CheckInput, 'coverage' | 'unmeasured' | 'coverageOf'> & { warnings: string[] };

/** The verdicts of the change with this coverage. */
type Judge = (measured: Partial<CheckInput> & Pick<CheckInput, 'coverage'>) => CheckResult;

const filesOf = (verdicts: Verdict[]) => [...new Set(verdicts.map((verdict) => verdict.file))];

/** Files with a verdict that coverage could still change. */
const pendingFiles = (result: CheckResult, threshold: number) =>
	filesOf(result.verdicts.filter((verdict) => needsCoverage(verdict, threshold)));

/** The coverage of these repo-relative files only, as one run measured them; absent files stay absent. */
function coverageOfFiles(root: string, from: LineCoverage, files: Iterable<string>, into: LineCoverage): void {
	for (const file of files) {
		const lines = from.get(path.resolve(root, file));
		if (lines) into.set(path.resolve(root, file), lines);
	}
}

/**
 * Runs tests only where coverage could change a verdict: first the package's `testFirst` (a narrow,
 * quick run) where it has one, then `test` for the files where something still fails. Each file is
 * judged by the coverage of the run that decided it: a file the first run settled keeps that run's
 * coverage, and only when its own package wrote a report (another package's tests reaching it do
 * not settle it); a file sent on gets the full run's coverage or, missing from it, none.
 */
async function measureLazily(tree: WorkingTree, input: Omit<CheckInput, 'coverage'>, judge: Judge, pending: string[]): Promise<Measurement> {
	const { repoRoot: root, config } = input;
	const full = new Set<string>();
	const partial = new Set<string>();
	const coverageOf = (file: string) => (full.has(file) ? 'full' : partial.has(file) ? 'partial' : 'none');
	const collect = (files: string[], mode: 'test' | 'testFirst') =>
		collectCoverage({ root, config, files, mode, run: true, tree });
	const first = pending.filter((file) => packageFor(config, file)?.testFirst);
	const narrow = first.length ? await collect(first, 'testFirst') : { coverage: new Map() as LineCoverage, warnings: [] as string[], reported: [] as string[] };
	const failing = new Set(pendingFiles(judge({ coverage: narrow.coverage }), config.threshold));
	const reported = new Set(narrow.reported);
	for (const file of first) if (!failing.has(file) && reported.has(packageFor(config, file)!.root)) partial.add(file);
	const coverage: LineCoverage = new Map();
	coverageOfFiles(root, narrow.coverage, partial, coverage);
	const rest = pending.filter((file) => !partial.has(file));
	if (rest.length === 0) return { coverage, warnings: narrow.warnings, coverageOf };
	const wide = await collect(rest, 'test');
	for (const file of rest) full.add(file);
	coverageOfFiles(root, wide.coverage, rest, coverage);
	return { coverage, warnings: [...narrow.warnings, ...wide.warnings], unmeasured: wide.unmeasured, coverageOf };
}

/** Reads the changed files on both sides: base from git, head from the judged commit or the working tree. */
function readersFor(root: string, baseSha: string, ref: string | undefined, changes: FileChange[], tree: WorkingTree): Pick<CheckInput, 'readBase' | 'readCurrent'> {
	const base = filesAt(root, baseSha, changes.map((change) => change.previousFile ?? change.file));
	const readBase = (file: string) => base.get(file);
	if (!ref) return { readBase, readCurrent: tree.read };
	const head = filesAt(root, ref, changes.map((change) => change.file));
	return { readBase, readCurrent: (file) => head.get(file) };
}

export async function runCheck(root: string, config: Config, options: Options): Promise<number> {
	const baseSha = mergeBase(root, options.base ?? config.base, options.ref);
	const changes = changedFiles(root, baseSha, options.ref);
	const tree = workingTree(root);
	const input = {
		repoRoot: root,
		config,
		changes,
		baseline: readBaseline(options.baselineFile ?? baselinePath(gitCommonDir(root), baseSha)),
		...readersFor(root, baseSha, options.ref, scoredChanges(config, changes), tree)
	};
	const parsed = parseChange(input);
	const judge: Judge = (measured) => checkChange({ ...input, ...measured }, parsed);
	// Judged at 0% coverage first: tests run only where coverage could change a verdict, so a copy
	// edit, a simple function or an old one that did not get more complex costs no test run.
	const atZero = judge({ coverage: new Map() });
	assertCommitted(root, config, options, filesOf(atZero.verdicts));
	const pending = pendingFiles(atZero, config.threshold);
	// --no-run reads the reports on disk for every touched file: they cost nothing.
	const collected: Measurement = !options.run
		? await collectCoverage({ root, config, files: filesOf(atZero.verdicts), mode: 'test', run: false, tree })
		: pending.length
			? await measureLazily(tree, input, judge, pending)
			: { coverage: new Map(), warnings: [], coverageOf: () => 'none' };
	const result = judge(collected);
	result.warnings.unshift(...collected.warnings);
	console.log(options.format === 'json' ? jsonReport(result) : markdownReport(result, config.threshold));
	if (result.failed) return 1;
	return result.incomplete ? 2 : 0;
}
