/** Which tests a check runs: none where coverage cannot matter, `testFirst`, then `test`, per package. */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { branchy, commit, configure, full, git, output, repo, run, write } from './repo.js';

describe('running tests only where coverage could change a verdict', () => {
	const ran = (marker: string) => fs.existsSync(path.join(repo, marker));
	const writes = (lines: string, marker: string) => `touch ${marker}; printf 'SF:src/price.ts\\n${lines}end_of_record\\n' > lcov.info`;

	it('runs no tests for functions that pass at any coverage', async () => {
		configure({ test: 'touch ran; exit 1' });
		write('src/add.ts', 'export function add(a, b) {\n\treturn a + b + 1;\n}\n');
		write('src/twice.ts', 'export const twice = (n) => (n > 0 ? n * 2 : 0);\n');
		commit('simple');
		expect(await run()).toBe(0);
		expect(ran('ran')).toBe(false);
		expect(output.join('\n')).toContain('| – | 1 | – | `src/add.ts:1` add | ✓ changed: passes at any coverage |');
		expect(output.join('\n')).toContain('2 decided by complexity alone, without running tests.');
	});

	it('runs no tests for an old function that did not get more complex, and does not claim it is let through', async () => {
		git('checkout', '-q', 'main');
		write('src/price.ts', branchy);
		commit('price');
		git('checkout', '-qb', 'edit');
		configure({ test: 'touch ran; exit 1' });
		write('src/price.ts', branchy.replace('return 1;', 'return 10;'));
		commit('edit price');
		expect(await run()).toBe(0);
		expect(ran('ran')).toBe(false);
		expect(output.join('\n')).toContain('| – | 6 | – | `src/price.ts:1` price | ✓ changed: not more complex; not measured (it cannot fail) |');
		expect(output.join('\n')).not.toContain('Let through');
	});

	it.each([['--strict', {}], ['"strict" in the config', { strict: true }]])('%s fails an old function its tests leave over the threshold', async (how, rest) => {
		git('checkout', '-q', 'main');
		write('src/price.ts', branchy);
		commit('price');
		git('checkout', '-qb', 'edit');
		configure({ test: `${writes('DA:2,0\\n', 'ran')}` }, rest);
		write('src/price.ts', branchy.replace('return 1;', 'return 10;'));
		commit('edit price');
		const args = how === '--strict' ? ['--strict'] : [];
		expect(await run(...args)).toBe(1);
		expect(ran('ran')).toBe(true);
		expect(output.join('\n')).toContain('| 42.0 | 6 | 0% | `src/price.ts:1` price | ✗ changed: strict: over 30 before too, not more complex |');
		configure({ test: writes(full, 'ran') }, rest);
		commit('with tests');
		expect(await run(...args)).toBe(0);
	});

	it('still fails without tests what no coverage can pass', async () => {
		configure({ test: 'touch ran; exit 1' });
		const huge = `export function huge(x) {\n${Array.from({ length: 31 }, (_, i) => `\tif (x === ${i}) return ${i};`).join('\n')}\n\treturn -1;\n}\n`;
		write('src/huge.ts', huge);
		commit('huge');
		expect(await run()).toBe(1);
		expect(ran('ran')).toBe(false);
		expect(output.join('\n')).toContain('| – | 32 | – | `src/huge.ts:1` huge | ✗ new: new function over 30 |');
	});

	it('stops after testFirst when its coverage passes what needed coverage', async () => {
		configure({ testFirst: writes(full, 'first'), test: 'touch wide; exit 1' });
		write('src/price.ts', branchy);
		commit('price');
		expect(await run()).toBe(0);
		expect([ran('first'), ran('wide')]).toEqual([true, false]);
		expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `src/price.ts:1` price | ✓ new |');
	});

	it('gives testFirst only the tests that name the changed module, and test also those one module away', async () => {
		configure({ testFirst: 'echo {tests} > first', test: `echo {tests} > wide; ${writes(full, 'ran')}` });
		write('src/price.ts', branchy);
		write('src/cart.ts', "import { price } from './price';\n");
		write('src/price.test.ts', "import '../src/price';\n");
		write('src/cart.test.ts', "import '../src/cart';\n");
		commit('price, used by the cart');
		expect(await run()).toBe(0);
		const tests = (marker: string) => fs.readFileSync(path.join(repo, marker), 'utf8').trim();
		expect(tests('first')).toBe('src/price.test.ts');
		expect(tests('wide')).toBe('src/cart.test.ts src/price.test.ts');
	});

	describe('"tests" globs outside the package', () => {
		const runner = `echo {tests} > ran; printf 'SF:price.ts\\n${full}end_of_record\\n' > lcov.info`;
		const chosen = (root: string) => fs.readFileSync(path.join(repo, root, 'ran'), 'utf8').trim();
		beforeEach(() => {
			write('.gitignore', 'ran\nlcov.info\n');
			write('scripts/price.ts', branchy);
			for (const file of ['test/price.test.ts', 'cli/test/price.test.ts', 'cli/test/other.test.ts', 'cli/src/price.test.ts']) {
				write(file, file.includes('other') ? '' : "import '../../scripts/price';\n");
			}
		});

		it("find another package's tests in the folder they name, and tests no package owns", async () => {
			const cli = { root: 'cli', coverage: 'lcov.info' };
			configure([{ root: 'scripts', coverage: 'lcov.info', test: runner, tests: ['../cli/test/**/*.test.ts', '../test/*.test.ts'] }, cli]);
			commit('scripts, tested elsewhere');
			expect(await run()).toBe(0);
			expect(chosen('scripts')).toBe('../cli/test/price.test.ts ../test/price.test.ts');
			write('cli/test/price.test.ts', 'not committed');
			expect(await run('--ref', 'HEAD')).toBe(2);
			expect(output.join('\n')).toContain('cli/test/price.test.ts');
		});

		it("do not collect every package's tests through ** or the default", async () => {
			for (const tests of [['**/*.test.ts'], undefined, ['cli/test/**', '**/*.test.ts']]) {
				configure([{ root: '.', coverage: 'lcov.info', test: runner.replace('price.ts', 'scripts/price.ts'), tests }, { root: 'cli', coverage: 'lcov.info' }]);
				commit(`tests ${tests}`);
				expect(await run()).toBe(0);
				expect(chosen('.')).toBe(tests?.length === 2 ? 'cli/test/price.test.ts test/price.test.ts' : 'test/price.test.ts');
			}
		});

		it('leave the function untested when no test reaches it, with the same verdict from --no-run', async () => {
			configure([{ root: 'scripts', coverage: 'lcov.info', test: runner }]);
			commit('no test in the package');
			for (const args of [[], ['--no-run']]) {
				expect(await run(...args)).toBe(1);
				expect(output.join('\n')).toContain('| 42.0 | 6 | 0% | `scripts/price.ts:1` price | ✗ new: new function over 30 |');
			}
		});
	});

	it('runs test for what testFirst could not pass, and judges by its coverage', async () => {
		configure({ testFirst: writes('DA:2,0\\n', 'first'), test: writes(full, 'wide') });
		write('src/price.ts', branchy);
		commit('price');
		expect(await run()).toBe(0);
		expect([ran('first'), ran('wide')]).toEqual([true, true]);
		expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `src/price.ts:1` price | ✓ new |');
	});

	it('runs the packages one after another by default, and at the same time with "concurrency", with the same report', async () => {
		const pkg = (root: string) => ({
			root,
			coverage: 'lcov.info',
			test: `echo start ${root} >> ../order; sleep ${root === 'a' ? 0.4 : 0.1}; echo end ${root} >> ../order; printf 'SF:price.ts\\n${full}end_of_record\\n' > lcov.info; exit ${root === 'a' ? 1 : 0}`
		});
		const packages = [pkg('a'), pkg('b')];
		write('.gitignore', 'order\nlcov.info\n');
		write('a/price.ts', branchy);
		write('b/price.ts', branchy);
		const order = () => fs.readFileSync(path.join(repo, 'order'), 'utf8').trim().split('\n');
		const reports: string[] = [];
		for (const concurrency of [undefined, 2]) {
			fs.rmSync(path.join(repo, 'order'), { force: true });
			write('crap.config.json', JSON.stringify({ base: 'main', concurrency, packages }));
			commit(`concurrency ${concurrency}`);
			expect(await run()).toBe(0);
			reports.push(output.join('\n'));
			expect(order()).toEqual(concurrency ? expect.arrayContaining(['start a', 'start b']) : ['start a', 'end a', 'start b', 'end b']);
		}
		expect(order().slice(0, 2).sort()).toEqual(['start a', 'start b']); // both had started before one ended
		expect(reports[1]).toBe(reports[0]);
		expect(reports[0]).toContain('| 6.0 | 6 | 100% | `b/price.ts:1` price | ✓ new |');
	});

	it('takes turns whatever the limit when two packages write into the same report folder', async () => {
		const test = "echo start >> ../order; sleep 0.1; echo end >> ../order; printf 'SF:price.ts\\nDA:2,1\\nend_of_record\\n' > ../out/lcov.info";
		write('crap.config.json', JSON.stringify({ base: 'main', concurrency: 2, packages: ['a', 'b'].map((root) => ({ root, coverage: '../out/lcov.info', test })) }));
		write('a/price.ts', branchy);
		write('b/price.ts', branchy);
		write('out/.keep', '');
		commit('shared report folder');
		await run();
		expect(fs.readFileSync(path.join(repo, 'order'), 'utf8')).toBe('start\nend\nstart\nend\n');
	});

	it("judges a package's files by its own threshold, in the verdict, in which tests run and in the report", async () => {
		const pkg = (root: string, rest: object) => ({ root, coverage: 'lcov.info', test: 'touch ran; echo > lcov.info', ...rest });
		write('strict/four.ts', branchy.replace(" || seats === 0", '').replace('price', 'four')); // complexity 5: CRAP 30 untested
		write('loose/four.ts', branchy.replace(" || seats === 0", '').replace('price', 'four'));
		configure([pkg('strict', { threshold: 10 }), pkg('loose', {})]);
		commit('two packages');
		expect(await run()).toBe(1);
		expect([ran('strict/ran'), ran('loose/ran')]).toEqual([true, false]);
		const text = output.join('\n');
		expect(text).toContain('| 30.0 | 5 | 0% | `strict/four.ts:1` four | ✗ new: new function over 10 |');
		expect(text).toContain('`loose/four.ts:1` four | ✓ new: passes at any coverage |');
		expect(text).toContain('2 function(s) checked against CRAP 10 and 30: 1 failed');
	});

	it('refuses a threshold that is not a number: it would judge nothing', async () => {
		configure([{ root: '.', coverage: 'lcov.info', threshold: '10' }]);
		expect(await run()).toBe(2);
		expect(output.join('\n')).toContain('"threshold" must be a number over 0');
	});

	it('refuses a concurrency that would run nothing', async () => {
		write('crap.config.json', JSON.stringify({ base: 'main', concurrency: 0 }));
		expect(await run()).toBe(2);
		expect(output.join('\n')).toContain('"concurrency" must be a whole number from 1');
	});

	it('goes on to test when testFirst writes no report, without calling the package unmeasured', async () => {
		configure({ testFirst: 'true', test: writes(full, 'wide') });
		write('src/price.ts', branchy);
		commit('price');
		expect(await run()).toBe(0);
		expect(output.join('\n')).not.toContain('no coverage report');
	});

	describe('each file keeps the coverage of the run that decided it', () => {
		const packages = (a: object, b: object) =>
			write('crap.config.json', JSON.stringify({ base: 'main', packages: [{ root: 'a', coverage: 'lcov.info', ...a }, { root: 'b', coverage: 'lcov.info', ...b }] }));
		const covers = (file: string, lines: string) => `printf 'SF:${file}\\n${lines}end_of_record\\n' > lcov.info`;

		const table = () => output.join('\n').split('\n').filter((line) => line.startsWith('| '));
		/** The table of a run, which `--no-run` must repeat from the reports that run left. */
		const sameWithoutRun = async (status: number) => {
			expect(await run()).toBe(status);
			const live = table();
			expect(await run('--no-run')).toBe(status);
			expect(table()).toEqual(live);
			return live.join('\n');
		};
		const coversOtherToo = "; printf 'SF:other.ts\\nDA:2,1\\nDA:3,1\\nDA:4,1\\nend_of_record\\n' >> lcov.info";
		const twoPackages = () => {
			write('a/other.ts', branchy.replace('price', 'other'));
			write('b/price.ts', branchy);
			commit('two packages');
		};

		it("counts what another package's first run measured, with a warning when the own package wrote no report", async () => {
			packages({ testFirst: covers('../b/price.ts', full) + coversOtherToo }, { testFirst: 'true', test: 'true' });
			twoPackages();
			expect(await sameWithoutRun(0)).toContain('| 6.0 | 6 | 100% | `b/price.ts:1` price | ✓ new |');
			expect(output.join('\n')).toContain('no coverage report at b/lcov.info');
			expect(await run()).toBe(0);
			expect(output.join('\n')).toContain('no coverage report at b/lcov.info');
		});

		it("adds another package's first run to a file its own tests do not reach, or reach without covering it", async () => {
			for (const test of ['touch ran {tests}', covers('elsewhere.ts', 'DA:1,1\\n')]) {
				packages({ testFirst: covers('../b/price.ts', full) + coversOtherToo }, { test });
				twoPackages();
				expect(await sameWithoutRun(0)).toContain('| 6.0 | 6 | 100% | `b/price.ts:1` price | ✓ new |');
				expect(output.join('\n')).not.toContain('Warning');
			}
			expect(ran('b/ran')).toBe(false);
		});

		it('judges a file sent on to the full run without the first run of the same package', async () => {
			packages({ testFirst: covers('price.ts', `${full}DA:7,0\\n`), test: covers('elsewhere.ts', 'DA:1,1\\n') }, {});
			write('a/price.ts', branchy + branchy.replace('price', 'other'));
			commit('one package');
			expect(await sameWithoutRun(1)).toContain('| 42.0 | 6 | 0% | `a/price.ts:1` price | ✗ new: new function over 30 |');
		});

		it('lets a full run without a report leave only what coverage could change unmeasured', async () => {
			const huge = `export function huge(x) {\n${Array.from({ length: 31 }, (_, i) => `\tif (x === ${i}) return ${i};`).join('\n')}\n\treturn -1;\n}\n`;
			configure({ testFirst: writes(full, 'first'), test: 'true' });
			write('src/price.ts', branchy + huge);
			write('src/other.ts', branchy.replace('price', 'other'));
			commit('settled file with a hopeless function, and a file sent on');
			expect(await run()).toBe(1);
			const text = output.join('\n');
			expect(text).toContain('| 6.0 | 6 | 100% | `src/price.ts:1` price | ✓ new |');
			expect(text).toContain('`src/price.ts:6` huge | ✗ new: new function over 30 |');
			expect(text).toContain('| – | 6 | – | `src/other.ts:1` other | ? new: not measured (no coverage report) |');
		});

		it("shows a pass another package's tests measured, while the own package wrote no report", async () => {
			packages({ test: covers('../b/price.ts', full) }, { test: 'true' });
			write('a/add.ts', 'export function add(a, b) {\n\treturn a && b ? a + b : 0;\n}\n');
			write('a/other.ts', branchy.replace('price', 'other'));
			write('b/price.ts', branchy);
			commit('a covers b');
			expect(await run()).toBe(1); // a/other.ts: a's report does not cover it
			expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `b/price.ts:1` price | ✓ new |');
		});

		it('keeps the coverage that settled a file when the full run, for another file, reports it lower', async () => {
			const both = (a: string, b: string) => `printf 'SF:src/price.ts\\n${a}end_of_record\\nSF:src/other.ts\\n${b}end_of_record\\n' > lcov.info`;
			configure({ testFirst: both(full, ''), test: both('DA:2,0\\nDA:3,0\\nDA:4,0\\n', full) });
			write('src/price.ts', branchy);
			write('src/other.ts', branchy.replace('price', 'other'));
			commit('two files');
			expect(await run()).toBe(0);
			expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `src/price.ts:1` price | ✓ new |');
			expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `src/other.ts:1` other | ✓ new |');
		});
	});

	it('--no-run still measures every touched function from the reports on disk', async () => {
		write('src/price.ts', branchy.replace('return 1;', 'return 10;'));
		write('src/add.ts', 'export function add(a, b) {\n\treturn a + b + 1;\n}\n');
		write('lcov.info', 'SF:src/add.ts\nDA:2,1\nend_of_record\n');
		commit('price and add');
		expect(await run('--no-run')).toBe(1);
		expect(output.join('\n')).toContain('| 1.0 | 1 | 100% | `src/add.ts:1` add | ✓ changed |');
		expect(output.join('\n')).not.toContain('decided by complexity alone');
	});
});
