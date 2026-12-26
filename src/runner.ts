/** Runs a package's test command with coverage. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import picomatch from 'picomatch';

export const DEFAULT_TEST_GLOBS = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * `{files}` and `{tests}` become the quoted paths, in one pass (a file named `{tests}.ts` stays a
 * name) and without `$` patterns; a command without them runs as written.
 */
export function buildCommand(template: string, files: string[], tests: string[] = []): string {
	const values: Record<string, string> = {
		'{files}': files.map(shellQuote).join(' '),
		'{tests}': tests.map(shellQuote).join(' ')
	};
	return template.replace(/\{files\}|\{tests\}/g, (placeholder) => values[placeholder]);
}

export type RunResult = { ok: boolean; output: string };

/** Without stdin: a git hook's own input must not reach the tests. */
export function runTests(command: string, cwd: string): Promise<RunResult> {
	return new Promise((resolve) => {
		const child = spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
		child.on('error', (error) => resolve({ ok: false, output: error.message }));
		child.on('close', (code) => resolve({ ok: code === 0, output: Buffer.concat([...stdout, ...stderr]).toString('utf8') }));
	});
}

/** Repo-relative files made relative to the package root, as test runners expect them. */
export function relativeToPackage(repoRoot: string, packageRoot: string, files: string[]): string[] {
	const absoluteRoot = path.resolve(repoRoot, packageRoot);
	return files.map((file) => path.relative(absoluteRoot, path.resolve(repoRoot, file)));
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches the module's file name as a whole word: an import (`'../module.js'`) as well as a
 * reference through a generated API (`internal.tasks.module`). A common name only adds tests.
 */
function referencePattern(file: string): RegExp {
	const stem = escapeRegExp(path.basename(file).replace(/\.[cm]?[jt]sx?$/, ''));
	return new RegExp(`(?:^|[^A-Za-z0-9_$])${stem}(?:[^A-Za-z0-9_$]|$)`);
}

export type TestSearch = {
	/** Package-relative files of the package. */
	packageFiles: string[];
	testGlobs: string[];
	/** Changed package-relative source files. */
	changed: string[];
	read: (file: string) => string | undefined;
	/** Source files that may link a test to the change (not tests, not generated code). */
	isLinkingSource: (file: string) => boolean;
	/** 1: tests that mention the changed module; 2: also tests of the modules that mention it. */
	depth?: number;
};

const mentionsAny = (text: string | undefined, patterns: RegExp[]) =>
	text !== undefined && patterns.some((pattern) => pattern.test(text));

/**
 * Test files that reach a changed module by name, directly or through `depth - 1` modules that
 * mention it. A cheap stand-in for the import graph when the runner's own one reaches every test
 * (a generated API that imports everything); generated files are skipped as links for that reason.
 */
export function testsImporting(search: TestSearch): string[] {
	const isTest = picomatch(search.testGlobs, { dot: true });
	const tests = search.packageFiles.filter(isTest);
	const sources = search.packageFiles.filter((file) => !isTest(file) && search.isLinkingSource(file));
	const found = new Set<string>();
	let modules = search.changed;
	for (let level = 0; level < (search.depth ?? 2) && modules.length > 0; level++) {
		const patterns = modules.map(referencePattern);
		for (const test of tests) if (mentionsAny(search.read(test), patterns)) found.add(test);
		const seen = new Set(modules);
		modules = sources.filter((file) => !seen.has(file) && mentionsAny(search.read(file), patterns));
	}
	return tests.filter((test) => found.has(test));
}
