/**
 * Verdicts of checks that ran tests, so that checking the same code again (by hand before a pull
 * request, then by the pre-push hook) does not run them twice. A verdict is reused only for the
 * same code, merge base, rules and installed dependencies, in the same checkout and for a limited
 * time: services, databases and ignored files such as `.env` can change a test run too, and
 * nothing here can see them.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckInput, CheckResult } from './analyze.js';
import { coverageOutput, type Config } from './config.js';
import { gitCommonDir, treeSha, uncommittedFiles } from './git.js';
import { version } from './version.js';

export const MAX_AGE_MINUTES = 120;
const MAX_ENTRIES = 20;

/** Written by package managers on every install that changes something: pnpm, npm, yarn 2+ and yarn 1. */
const INSTALL_RECORDS = ['.modules.yaml', '.package-lock.json', '.yarn-state.yml', '.yarn-integrity'];

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** What is installed in this folder: the install records, and the package names for managers without one. */
function installedIn(folder: string): unknown {
	const modules = path.join(folder, 'node_modules');
	if (!fs.existsSync(modules)) return undefined;
	const records = INSTALL_RECORDS.map((name) => fs.statSync(path.join(modules, name), { throwIfNoEntry: false })?.mtimeMs);
	return [records, fs.readdirSync(modules).filter((name) => !name.startsWith('.')).sort()];
}

/**
 * Everything known to shape the verdict, or undefined when the working tree is not exactly the
 * judged commit (untracked files count, the check's own reports do not): then nothing is reused.
 */
export function cacheKey(input: Pick<CheckInput, 'repoRoot' | 'config' | 'baseline'>, baseSha: string, ref = 'HEAD'): string | undefined {
	const { repoRoot: root, config, baseline } = input;
	const isReport = coverageOutput(config);
	if (uncommittedFiles(root, ref, ['.']).some((file) => !isReport(file))) return undefined;
	const folders = ['.', ...config.packages.map((pkg) => pkg.root)].map((folder) => path.resolve(root, folder));
	const { NODE_ENV, NODE_OPTIONS } = process.env;
	return hash([
		version(), root, treeSha(root, ref), baseSha, config, baseline,
		process.version, process.execPath, NODE_ENV, NODE_OPTIONS, folders.map(installedIn)
	]);
}

type Entry = { checkedAt: number; result: CheckResult };

const folderOf = (root: string) => path.join(gitCommonDir(root), 'crap-check');
const fileOf = (root: string, key: string) => path.join(folderOf(root), `verdict-${key}.json`);

/** The stored result and its age, unless there is none, it is too old or it cannot be read. */
export function readVerdict(root: string, key: string): { result: CheckResult; minutes: number } | undefined {
	try {
		const { checkedAt, result } = JSON.parse(fs.readFileSync(fileOf(root, key), 'utf8')) as Entry;
		const minutes = (Date.now() - checkedAt) / 60_000;
		return minutes >= 0 && minutes < MAX_AGE_MINUTES ? { result, minutes: Math.round(minutes) } : undefined;
	} catch {
		return undefined;
	}
}

/** Keeps the newest verdicts only, whatever checkout they came from. */
function prune(folder: string): void {
	const entries = fs
		.readdirSync(folder)
		.filter((name) => name.startsWith('verdict-'))
		.map((name) => ({ file: path.join(folder, name), at: fs.statSync(path.join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
		.sort((a, b) => b.at - a.at);
	const oldest = Date.now() - MAX_AGE_MINUTES * 60_000;
	entries.forEach(({ file, at }, index) => (index >= MAX_ENTRIES || at < oldest) && fs.rmSync(file, { force: true }));
}

/** A full verdict. A failure beside a warning (failing tests, say) may be the setup's, so it runs again. */
const isReusable = (result: CheckResult) => !result.incomplete && !(result.failed && result.warnings.length > 0);

/**
 * Stores a reusable result; any other one takes back what was stored for this key. A git directory
 * that cannot be written costs only the next run's time.
 */
export function writeVerdict(root: string, key: string, result: CheckResult): void {
	const file = fileOf(root, key);
	try {
		if (!isReusable(result)) return fs.rmSync(file, { force: true });
		fs.mkdirSync(folderOf(root), { recursive: true });
		// Renamed into place, so that a check in another worktree never reads half a file.
		fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify({ checkedAt: Date.now(), result } satisfies Entry));
		fs.renameSync(`${file}.${process.pid}`, file);
		prune(folderOf(root));
	} catch (error) {
		console.error(`crap-check: the verdict was not stored for the next check: ${(error as Error).message}`);
	}
}
