/** The CLI with a hand-written LCOV report (`--no-run`), the baseline cache and the exit codes. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args.js';
import { filesAt } from '../src/git.js';
import { branchy, commit, cwd, git, output, repo, run, simple, write } from './repo.js';

describe('crap-check', () => {
	it('prints help and the version', async () => {
		expect(await run('--help')).toBe(0);
		expect(output.join('\n')).toContain('Usage: crap-check');
		expect(await run('--version')).toBe(0);
		expect(output.join('\n')).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it('passes a change that touches no function', async () => {
		write('README.md', '# Title\n');
		commit('docs');
		expect(await run('--no-run')).toBe(0);
		expect(output.join('\n')).toContain('No changed JavaScript or TypeScript functions.');
	});

	it('fails with exit 1 on an untested new function over the threshold', async () => {
		write('src/price.ts', branchy);
		commit('price');
		expect(await run('--no-run')).toBe(1);
		expect(output.join('\n')).toContain('| 42.0 | 6 | 0% | `src/price.ts:1` price | ✗ new: new function over 30 |');
	});

	it('passes once the coverage report covers it', async () => {
		write('src/price.ts', branchy);
		write('lcov.info', 'SF:src/price.ts\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n');
		commit('price with tests');
		expect(await run('--no-run')).toBe(0);
	});

	it('compares a changed function with the stored baseline of the base commit', async () => {
		git('checkout', '-q', 'main');
		write('src/add.ts', `export function add(a, b) {\n\treturn a && b ? a + b : 0;\n}\n`);
		commit('base add');
		expect(await run('baseline', '--no-run')).toBe(0);
		expect(output.join('\n')).toMatch(/Baseline for [0-9a-f]{12}: 1 functions/);
		git('checkout', '-qb', 'feature-2');
		write('src/add.ts', `export function add(a, b) {\n\treturn a && b ? a + b : a || b || 0;\n}\n`);
		commit('add more branches');
		expect(await run('--no-run', '--json')).toBe(0);
		const result = JSON.parse(output[0]);
		expect(result.verdicts[0]).toMatchObject({ name: 'add', kind: 'changed', base: { crap: 3 } });
	});

	it('lists the worst functions of the project with --all', async () => {
		write('src/price.ts', branchy);
		commit('price');
		expect(await run('--all', '--no-run')).toBe(0);
		expect(output[0].split('\n')[2]).toContain('price');
	});

	describe('--all --fail-over', () => {
		it('lists every function over the number, whatever the row limit, and exits 1', async () => {
			for (const name of ['one', 'two', 'three']) write(`src/${name}.ts`, branchy.replace('price', name));
			commit('three untested functions');
			expect(await run('--all', '--no-run', '--fail-over', '30', '--limit', '1')).toBe(1);
			expect(output[0].split('\n')).toHaveLength(2 + 3 + 2);
			expect(output[0]).toContain('| 42.0 | 6 | 0% | `src/three.ts:1` three |');
			expect(output[0]).toContain('3 of 4 functions are over CRAP 30.');
			expect(output[0]).not.toContain('src/add.ts');
		});

		it('passes when none is over: a function at the number is not', async () => {
			write('src/price.ts', branchy);
			commit('price');
			expect(await run('--all', '--no-run', '--fail-over', '42')).toBe(0);
			expect(output).toEqual(['0 of 2 functions are over CRAP 42.']);
		});

		it('is no verdict when there is nothing to look at, or a package was not measured', async () => {
			expect(await run('--all', '--no-run', '--fail-over', '30')).toBe(0);
			write('crap.config.json', JSON.stringify({ include: ['lib/**'], packages: [{ root: '.', coverage: 'lcov.info' }] }));
			expect(await run('--all', '--no-run', '--fail-over', '30')).toBe(2);
			expect(output.join('\n')).toContain('--fail-over found no function to judge');
			write('crap.config.json', JSON.stringify({ packages: [{ root: '.', coverage: 'lcov.info' }, { root: 'src', coverage: 'lcov.info' }] }));
			write('tool.js', branchy);
			git('add', '-A');
			expect(await run('--all', '--no-run', '--fail-over', '50')).toBe(2);
			expect(await run('--all', '--no-run', '--fail-over', '30')).toBe(1);
		});

		it.each([
			[['--fail-over', '30'], '--fail-over works with --all only'],
			[['--all', '--fail-over', 'x'], '--fail-over needs a number, not "x"'],
			[['--all', '--fail-over', '--no-run'], '--fail-over needs a number, not "--no-run"'],
			[['--all', '--limit', 'ten'], '--limit needs a number, not "ten"']
		])('refuses %j', async (args, message) => {
			expect(await run(...args)).toBe(2);
			expect(output.join('\n')).toContain(message);
		});
	});

	it('runs the test command, warns about failing tests and still reads the fresh coverage', async () => {
		const writeCoverage = "printf 'SF:src/price.ts\\nDA:2,1\\nDA:3,1\\nDA:4,1\\nend_of_record\\n' > lcov.info";
		write(
			'crap.config.json',
			JSON.stringify({ base: 'main', packages: [{ root: '.', coverage: 'lcov.info', test: `${writeCoverage}; exit 1` }] })
		);
		write('src/price.ts', branchy);
		commit('price, tests failing');
		expect(await run()).toBe(0);
		expect(output.join('\n')).toContain('Warning: tests failed in .; coverage may be incomplete');
		expect(output.join('\n')).toContain('| 6.0 | 6 | 100% |');
	});

	it('never reads a coverage report left over from an earlier run', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: '.', coverage: 'lcov.info', test: 'true' }] }));
		write('src/price.ts', branchy);
		write('lcov.info', 'SF:src/price.ts\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n');
		commit('price with a stale report');
		expect(await run()).toBe(2);
		expect(output.join('\n')).toContain('no coverage report at lcov.info');
		expect(output.join('\n')).toContain('| – | 6 | – | `src/price.ts:1` price | ? new: not measured (no coverage report) |');
	});

	it('--all and baseline give no numbers for a package without a coverage report', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: '.', coverage: 'missing.info' }] }));
		commit('no report');
		expect(await run('--all', '--no-run')).toBe(2);
		expect(output.join('\n')).toContain('Not measured (no coverage report, left out): .');
		expect(await run('baseline', '--no-run', '--output', path.join(repo, 'b.json'))).toBe(2);
		expect(fs.existsSync(path.join(repo, 'b.json'))).toBe(false);
	});

	it('runs no tests when the change touches no function, only text in a source file', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: '.', coverage: 'lcov.info', test: 'exit 7' }] }));
		write('src/copy.ts', 'export const title = "Old";\n');
		commit('copy');
		git('checkout', '-q', 'main');
		git('merge', '-q', 'feature');
		git('checkout', '-qb', 'edit');
		write('src/copy.ts', 'export const title = "New";\n');
		commit('edit copy');
		expect(await run()).toBe(0);
		expect(output.join('\n')).not.toContain('tests failed');
	});

	it('still fails a measured package while another one has no report', async () => {
		write('crap.config.json', JSON.stringify({
			base: 'main',
			packages: [{ root: 'a', coverage: 'lcov.info' }, { root: 'b', coverage: 'lcov.info' }]
		}));
		write('a/price.ts', branchy);
		write('a/lcov.info', 'SF:price.ts\nDA:9,1\nend_of_record\n');
		write('b/other.ts', branchy.replace('price', 'other'));
		commit('two packages');
		expect(await run('--no-run')).toBe(1);
		expect(output.join('\n')).toContain('✗ new');
		expect(output.join('\n')).toContain('? new: not measured');
	});

	it('with --ref judges the pushed commit, and refuses while the package has uncommitted changes', async () => {
		write('src/price.ts', branchy);
		commit('untested price');
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(1);
		expect(output.join('\n')).toContain('`src/price.ts:1` price | ✗ new');
		write('src/price.ts', 'export function price() {\n\treturn 1;\n}\n');
		write('src/price.test.ts', "it('covers price', () => {});\n");
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(2);
		expect(output.join('\n')).toMatch(/uncommitted changes in \. \(.*src\/price\.ts.*\): commit or stash them first/);
		expect(await run('--no-run')).toBe(0); // without --ref the working tree counts
	});

	it('with --ref reads the config from the commit and ignores uncommitted non-code files', async () => {
		write('src/price.ts', branchy);
		commit('untested price');
		write('crap.config.json', JSON.stringify({ base: 'main', threshold: 50, packages: [{ root: '.', coverage: 'lcov.info' }] }));
		write('NOTES.txt', 'scratch\n');
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(1); // the committed threshold, 30, applies
	});

	it('with --ref refuses an uncommitted test fixture, which could lend coverage', async () => {
		write('src/price.ts', branchy);
		commit('untested price');
		write('src/cases.json', '[1, 2, 3]\n');
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(2);
		expect(output.join('\n')).toMatch(/uncommitted changes in \. \(src\/cases\.json\)/);
	});

	it('with --ref is not stopped by the coverage report a previous run left behind', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: '.', coverage: 'coverage/lcov.info' }] }));
		write('src/math.ts', simple);
		commit('add');
		write('coverage/lcov.info', 'SF:src/math.ts\nDA:2,1\nend_of_record\n');
		write('coverage/lcov-report/index.html', '<html></html>\n');
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(0);
		write('src/notes.json', '{}\n');
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(2);
	});

	it('does not let a same-named callback inserted above an old one pass as the old one', async () => {
		git('checkout', '-q', 'main');
		const handler = (body: string) => `app.use((req, res) => {\n${body}\n});\n`;
		const old = handler("\tif (req.a && req.b) return 1;\n\tif (req.c || req.d) return 2;\n\treturn req.e ? 3 : 4;");
		write('src/routes.ts', old);
		commit('old handler');
		git('checkout', '-qb', 'insert');
		const inserted = handler("\tif (req.x && req.y) return 5;\n\tif (req.z || req.w) return 6;\n\treturn req.v ? 7 : 8;");
		write('src/routes.ts', inserted + old);
		commit('insert a new handler above');
		expect(await run('--no-run', '--base', 'main')).toBe(1);
		expect(output.join('\n')).toContain('app.use(<callback>) | ✗ new');
	});

	it('treats a copy inside a renamed file as new', async () => {
		git('checkout', '-q', 'main');
		write('src/legacy.ts', branchy);
		commit('legacy');
		git('checkout', '-qb', 'rename-copy');
		fs.rmSync(path.join(repo, 'src/legacy.ts'));
		write('src/renamed.ts', `${branchy}\n${branchy.replace('price', 'priceCopy')}`);
		commit('rename with a copy');
		expect(await run('--no-run', '--base', 'main')).toBe(1);
		expect(output.join('\n')).toContain('priceCopy | ✗ new');
	});

	it('scores only files inside a configured package', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: 'app', coverage: 'lcov.info' }] }));
		write('tools/price.ts', branchy);
		commit('untested code outside the package');
		expect(await run('--no-run')).toBe(0);
		expect(output.join('\n')).toContain('No changed JavaScript or TypeScript functions.');
	});

	it('sees the change whatever the user git config says about diffs', async () => {
		write('src/price.ts', branchy);
		commit('price');
		git('config', 'diff.mnemonicPrefix', 'true');
		git('config', 'diff.noprefix', 'true');
		git('config', 'diff.external', 'false');
		expect(await run('--no-run')).toBe(1);
	});

	it('sees files with spaces and non-ASCII characters in their names', async () => {
		write('src/ünï.ts', branchy);
		write('src/with space.ts', branchy.replace('price', 'price2'));
		commit('odd names');
		expect(await run('--no-run')).toBe(1);
		const text = output.join('\n');
		expect(text).toContain('src/ünï.ts:1');
		expect(text).toContain('src/with space.ts:1');
	});

	it('treats an untested function moved to another file as moved, not new', async () => {
		git('checkout', '-q', 'main');
		write('src/legacy.ts', `${simple}\n${branchy}`);
		commit('legacy');
		git('checkout', '-qb', 'move');
		write('src/legacy.ts', simple);
		write('src/moved.ts', branchy);
		commit('move price out');
		expect(await run('--no-run', '--base', 'main')).toBe(0);
		expect(output.join('\n')).toContain('⚠ moved');
	});

	it('treats a copy of an untested function that still exists as new', async () => {
		git('checkout', '-q', 'main');
		write('src/legacy.ts', branchy);
		commit('legacy');
		git('checkout', '-qb', 'copy');
		write('src/legacy.ts', `${branchy}\n${branchy.replace('price', 'priceCopy')}`);
		commit('copy');
		expect(await run('--no-run', '--base', 'main')).toBe(1);
		expect(output.join('\n')).toContain('priceCopy | ✗ new');
	});

	it('does not read a coverage report when the package has no test command to refresh it', async () => {
		write('src/price.ts', branchy);
		write('lcov.info', 'SF:src/price.ts\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n');
		commit('price with a stale report');
		expect(await run()).toBe(1);
		expect(output.join('\n')).toContain('has no "test" command: its functions count as untested');
	});

	it('adds a custom exclude to the default ones instead of replacing them', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', exclude: ['legacy/**'], packages: [{ root: '.', coverage: 'lcov.info' }] }));
		write('src/price.test.ts', `it('x', () => { ${branchy} });\n`);
		write('legacy/old.ts', branchy);
		commit('test and legacy');
		expect(await run('--no-run')).toBe(0);
	});

	it('runs from an install path with spaces', async () => {
		const install = fs.mkdtempSync(path.join(os.tmpdir(), 'inst dir with space-'));
		fs.cpSync(path.resolve(cwd, 'dist'), path.join(install, 'dist'), { recursive: true });
		fs.symlinkSync(path.resolve(cwd, 'node_modules'), path.join(install, 'node_modules'));
		fs.writeFileSync(path.join(install, 'package.json'), '{"type":"module"}');
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-repo-'));
		let status = 0;
		try {
			execFileSync('node', [path.join(install, 'dist/cli.js')], { cwd: outside, stdio: 'pipe' });
		} catch (error) {
			status = (error as { status: number }).status;
		}
		fs.rmSync(install, { recursive: true, force: true });
		fs.rmSync(outside, { recursive: true, force: true });
		expect(status).toBe(2); // "not a git repository", not a crash
	});

	it('reads many files at a commit in one go, telling missing files and folders from empty ones', async () => {
		write('src/empty.ts', '');
		write('src/ünï code.ts', 'export const ü = "ž";\n');
		write('src/line\nbreak.ts', simple);
		commit('odd files');
		write('src/add.ts', 'uncommitted');
		const texts = filesAt(repo, 'HEAD', ['src', 'gone.ts', 'src/empty.ts', 'src/ünï code.ts', 'src/line\nbreak.ts', 'src/add.ts', 'src/add.ts']);
		expect([...texts].sort()).toEqual([
			['src/add.ts', simple],
			['src/empty.ts', ''],
			['src/line\nbreak.ts', simple],
			['src/ünï code.ts', 'export const ü = "ž";\n']
		]);
		expect(() => filesAt(path.join(repo, 'src/add.ts'), 'HEAD', ['x'])).toThrow();
	});

	it('exits 2 with a message when something is wrong', async () => {
		expect(await run('--base', 'no-such-branch', '--no-run')).toBe(2);
		expect(output.join('\n')).toMatch(/^crap-check: /);
	});
});

describe('arguments', () => {
	it('parses commands and options', async () => {
		expect(parseArgs(['baseline', '--output', 'b.json', '--no-run'])).toMatchObject({
			command: 'baseline',
			output: 'b.json',
			run: false
		});
		expect(() => parseArgs(['--base'])).toThrow('--base needs a value');
		expect(() => parseArgs(['--what'])).toThrow('Unknown argument: --what');
	});
});
