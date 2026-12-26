/** The command line: commands, options and the help text. */

export type Options = {
	command: 'check' | 'baseline' | 'help' | 'version';
	all: boolean;
	run: boolean;
	strict: boolean;
	/** Whether a stored verdict of the same code may answer instead of a test run. */
	cache: boolean;
	format: 'markdown' | 'json';
	base?: string;
	config?: string;
	baselineFile?: string;
	output?: string;
	ref?: string;
	/** Rows of `--all`. */
	limit: number;
	/** With `--all`: list every function over this CRAP and fail when there is one. */
	failOver?: number;
};

class UsageError extends Error {}

export const USAGE = `Usage: crap-check [check] [options]   judge the functions the change touches (exit 0 ok, 1 failed, 2 no verdict)
       crap-check --all [--limit n]      the worst functions of the whole project
       crap-check --all --fail-over <n>  every function over CRAP n; exit 1 when there is one
       crap-check baseline [--output f]  store the CRAP of every function at HEAD

Options:
  --base <ref>       compare with this branch (default: config "base", origin/main)
  --ref <commit>     judge this commit, not the working tree (pre-push hook)
  --strict           fail every touched function over the threshold, old ones too
  --no-run           read the coverage reports on disk instead of running tests
  --no-cache         run the tests even when the same code was checked before
  --json             JSON instead of the Markdown table
  --baseline <file>  use this baseline file
  --config <file>    another config file (default crap.config.json)
  -h, --help         this help;  -v, --version  the version

Docs: https://github.com/bladerik/crap-check#readme`;

export function parseArgs(argv: string[]): Options {
	const options: Options = { command: 'check', all: false, run: true, strict: false, cache: true, format: 'markdown', limit: 20 };
	const valueOf = (index: number) => {
		const value = argv[index + 1];
		if (value === undefined) throw new UsageError(`${argv[index]} needs a value`);
		return value;
	};
	const numberOf = (index: number) => {
		const value = valueOf(index);
		if (!/^\d+(\.\d+)?$/.test(value)) throw new UsageError(`${argv[index]} needs a number, not "${value}"`);
		return Number(value);
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === 'check' || arg === 'baseline') options.command = arg;
		else if (arg === '--help' || arg === '-h') options.command = 'help';
		else if (arg === '--version' || arg === '-v') options.command = 'version';
		else if (arg === '--all') options.all = true;
		else if (arg === '--strict') options.strict = true;
		else if (arg === '--no-run') options.run = false;
		else if (arg === '--no-cache') options.cache = false;
		else if (arg === '--json') options.format = 'json';
		else if (arg === '--base') options.base = valueOf(i++);
		else if (arg === '--config') options.config = valueOf(i++);
		else if (arg === '--baseline') options.baselineFile = valueOf(i++);
		else if (arg === '--ref') options.ref = valueOf(i++);
		else if (arg === '--output') options.output = valueOf(i++);
		else if (arg === '--limit') options.limit = numberOf(i++);
		else if (arg === '--fail-over') options.failOver = numberOf(i++);
		else throw new UsageError(`Unknown argument: ${arg}`);
	}
	if (options.failOver !== undefined && !options.all) throw new UsageError('--fail-over works with --all only; a change is judged by the threshold of the config');
	return options;
}
