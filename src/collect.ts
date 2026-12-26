/**
 * Runs each package's tests with coverage and merges the reports. Failing tests do not stop the
 * check (it gates CRAP, not tests); they become a warning and their partial coverage still counts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { packageFor, type Config, type PackageConfig } from './config.js';
import { mergeCoverage, readCoverage, type LineCoverage } from './coverage.js';
import { buildCommand, DEFAULT_TEST_GLOBS, relativeToPackage, runTests, testsImporting } from './runner.js';
import { filesWithTests } from './testFiles.js';
import { sourceFileFilter } from './tiers.js';
import type { WorkingTree } from './workingTree.js';

export type CollectOptions = {
	root: string;
	config: Config;
	/** Changed (or all) repo-relative source files. */
	files: string[];
	mode: 'test' | 'testAll' | 'testFirst';
	run: boolean;
	/** Where to find test files for `{tests}`. */
	tree: WorkingTree;
};

/**
 * `coverage`: all reports together. `reports`: each one, by package root. `unmeasured`: package
 * roots whose tests should have written a report but did not.
 */
export type Collected = { coverage: LineCoverage; reports: Map<string, LineCoverage>; warnings: string[]; unmeasured: string[] };

/** ran: tests ran (or should have, with `--no-run`), a report is expected. untested: no test reaches the change. */
type RunOutcome = 'ran' | 'untested' | 'no command';

const ownFiles = (options: CollectOptions, pkg: PackageConfig) => options.files.filter((file) => packageFor(options.config, file) === pkg);

/** The files for `{tests}`; undefined when the command does not use it. */
function testsFor(options: CollectOptions, pkg: PackageConfig): string[] | undefined {
	if (!pkg[options.mode]?.includes('{tests}')) return undefined;
	const repoFiles = filesWithTests(options.config, pkg, options.tree.tracked());
	const inRepo = (file: string) => path.relative(options.root, path.resolve(options.root, pkg.root, file));
	const isSource = sourceFileFilter(options.config);
	return testsImporting({
		packageFiles: relativeToPackage(options.root, pkg.root, repoFiles),
		testGlobs: pkg.tests ?? DEFAULT_TEST_GLOBS,
		changed: relativeToPackage(options.root, pkg.root, ownFiles(options, pkg)),
		read: (file) => options.tree.read(inRepo(file)),
		isLinkingSource: (file) => isSource(inRepo(file)),
		// The first run is meant to be narrow: only tests that name the changed module.
		depth: options.mode === 'testFirst' ? 1 : pkg.testsDepth
	});
}

type PackageResult = { pkg: PackageConfig; outcome: RunOutcome; coverage?: LineCoverage; warnings: string[] };

/** Runs the package's tests, so that a fresh report can be read. */
async function runPackageTests(options: CollectOptions, pkg: PackageConfig, report: string, warnings: string[]): Promise<RunOutcome> {
	const command = pkg[options.mode];
	if (!command) {
		warnings.push(`${pkg.root} has no "${options.mode}" command: its functions count as untested`);
		return 'no command';
	}
	fs.rmSync(report, { force: true }); // never read a report left by an earlier run
	const tests = testsFor(options, pkg);
	if (tests?.length === 0) return 'untested';
	const files = relativeToPackage(options.root, pkg.root, ownFiles(options, pkg));
	const result = await runTests(buildCommand(command, files, tests), path.resolve(options.root, pkg.root));
	if (!result.ok) {
		const tail = result.output.trim().split('\n').slice(-8).join('\n');
		warnings.push(`tests failed in ${pkg.root}; coverage may be incomplete:\n${tail}`);
	}
	return 'ran';
}

/** `--no-run`: a missing report is no gap in the setup where a run would have found no test either. */
const withoutRun = (options: CollectOptions, pkg: PackageConfig, report: string): RunOutcome =>
	!fs.existsSync(report) && testsFor(options, pkg)?.length === 0 ? 'untested' : 'ran';

const reportOf = (options: CollectOptions, pkg: PackageConfig) => path.resolve(options.root, pkg.root, pkg.coverage);

async function measurePackage(options: CollectOptions, pkg: PackageConfig): Promise<PackageResult> {
	const report = reportOf(options, pkg);
	const warnings: string[] = [];
	const outcome = options.run ? await runPackageTests(options, pkg, report, warnings) : withoutRun(options, pkg, report);
	if (outcome !== 'ran' || !fs.existsSync(report)) return { pkg, outcome, warnings };
	return { pkg, outcome, warnings, coverage: readCoverage(report, path.resolve(options.root, pkg.root)) };
}

/** Runs `work` for every item, at most `limit` at a time; the results keep the order of the items. */
export async function inParallel<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = [];
	const queue = items.entries();
	const worker = async () => {
		for (const [index, item] of queue) results[index] = await work(item);
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

/** Runners empty their report folder first, so packages that share one take turns whatever the limit. */
function packagesAtOnce(options: CollectOptions, packages: PackageConfig[]): number {
	const folders = new Set(packages.map((pkg) => path.dirname(reportOf(options, pkg))));
	return folders.size < packages.length ? 1 : options.config.concurrency;
}

/** The packages whose tests to run: all of them, or those with a changed file. */
function packagesToRun({ config, files, mode }: CollectOptions): PackageConfig[] {
	if (mode === 'testAll') return config.packages;
	return [...new Set(files.map((file) => packageFor(config, file)))].filter((pkg) => pkg !== undefined);
}

export async function collectCoverage(options: CollectOptions): Promise<Collected> {
	const packages = packagesToRun(options);
	const collected: Collected = { coverage: new Map(), warnings: [], reports: new Map(), unmeasured: [] };
	for (const { pkg, outcome, coverage, warnings } of await inParallel(packages, packagesAtOnce(options, packages), (pkg) => measurePackage(options, pkg))) {
		collected.warnings.push(...warnings);
		if (coverage) {
			mergeCoverage(collected.coverage, coverage);
			collected.reports.set(pkg.root, coverage);
		}
		// A first run without a report only sends its files on to the full run.
		else if (outcome === 'ran' && options.mode !== 'testFirst') {
			collected.unmeasured.push(pkg.root);
			collected.warnings.push(
				`no coverage report at ${path.relative(options.root, reportOf(options, pkg))}: the tests did not start or wrote no coverage ` +
					'(missing dependencies or coverage provider?). Functions there are not measured.'
			);
		}
	}
	return collected;
}
