/** When a stored verdict answers instead of a test run, and when it must not. */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { branchy, commit, configure, full, git, output, repo, run, write } from './repo.js';

/** The test command counts its runs in a file git ignores, like the report. */
const covered = `echo run >> runs; printf 'SF:src/price.ts\\n${full}end_of_record\\n' > lcov.info`;
const uncovered = `echo run >> runs; printf 'SF:src/price.ts\\nDA:2,0\\nend_of_record\\n' > lcov.info`;
const runs = () => (fs.existsSync(path.join(repo, 'runs')) ? fs.readFileSync(path.join(repo, 'runs'), 'utf8').trim().split('\n').length : 0);
const stored = () => fs.readdirSync(path.join(repo, '.git/crap-check')).filter((name) => name.startsWith('verdict-'));

beforeEach(() => {
	write('.gitignore', 'lcov.info\nruns\nnode_modules\n.env\n');
	git('rm', '-q', '--cached', 'lcov.info');
	configure({ test: covered });
	write('src/price.ts', branchy);
	commit('price');
});
afterEach(() => void vi.useRealTimers());

describe('checking the same code again', () => {
	it('returns the stored report at once and says so: by hand first, then for the pushed commit', async () => {
		expect(await run()).toBe(0);
		const first = output.join('\n');
		expect(first).not.toContain('Same code checked');
		expect(await run('--ref', git('rev-parse', 'HEAD').trim())).toBe(0);
		expect(runs()).toBe(1);
		expect(output.join('\n')).toBe(`${first}\n\nSame code checked less than a minute ago: this is that result, no tests ran now (--no-cache runs them again).`);
		expect(await run('--json')).toBe(0);
		expect(JSON.parse(output[0])).toMatchObject({ checkedMinutesAgo: 0, verdicts: [{ name: 'price', status: 'ok', coverage: 1 }] });
	});

	it('keeps a failure a failure', async () => {
		configure({ test: uncovered });
		commit('untested');
		expect(await run()).toBe(1);
		expect(await run()).toBe(1);
		expect(runs()).toBe(1);
		expect(output.join('\n')).toContain('✗ new: new function over 30');
	});

	it('runs the tests with --no-cache, and replaces what was stored', async () => {
		await run();
		expect(await run('--no-cache')).toBe(0);
		expect(runs()).toBe(2);
		await run();
		expect(runs()).toBe(2);
	});

	it.each<[string, () => void]>([
		['another commit', () => (write('src/price.ts', `${branchy}\n`), commit('edit'))],
		['an uncommitted edit', () => write('src/price.ts', `${branchy}\n`)],
		['an untracked file', () => write('src/fixture.json', '{}')],
		['another base', () => {
			git('checkout', '-q', 'main');
			write('src/other.ts', '');
			commit('main moves on');
			git('checkout', '-q', 'feature');
			git('-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '-m', 'm', 'main');
		}],
		['a dependency install', () => write('node_modules/.package-lock.json', '{}')],
		['a package added by hand', () => write('node_modules/left/index.js', '')],
		['another NODE_ENV', () => vi.stubEnv('NODE_ENV', 'production')],
		['a baseline', () => write('.git/crap-check/baseline.json', JSON.stringify({ sha: 'x', createdAt: '', files: {} }))],
		['two hours later', () => vi.useFakeTimers({ now: Date.now() + 121 * 60_000, toFake: ['Date'] })]
	])('runs the tests again after %s', async (what, change) => {
		await run();
		change();
		await run(...(what === 'a baseline' ? ['--baseline', path.join(repo, '.git/crap-check/baseline.json')] : []));
		vi.unstubAllEnvs();
		expect(runs()).toBe(2);
		expect(output.join('\n')).not.toContain('Same code checked');
	});

	it('sees an uncommitted edit in a package whose root is written with a slash', async () => {
		write('web/src/price.ts', branchy);
		configure([
			{ root: '.', coverage: 'lcov.info', test: covered },
			{ root: 'web/', coverage: 'lcov.info', test: covered }
		]);
		commit('web');
		await run();
		write('web/src/price.ts', `${branchy}\n`);
		await run();
		expect(output.join('\n')).not.toContain('Same code checked');
	});

	it('runs the tests again with another config from outside the commit', async () => {
		await run();
		const other = path.join(repo, '.git/other.json');
		fs.writeFileSync(other, JSON.stringify({ base: 'main', threshold: 20, packages: [{ root: '.', coverage: 'lcov.info', test: covered }] }));
		await run('--config', other);
		expect(runs()).toBe(2);
	});

	it.each([
		['a report is missing', 'echo run >> runs', 2],
		['tests failed and so did the check', `${uncovered}; exit 1`, 1],
		['the tests changed the code', `${covered}; echo >> src/price.ts`, 0]
	])('stores nothing when %s', async (_, test, status) => {
		configure({ test });
		commit('config');
		expect(await run()).toBe(status);
		git('checkout', '-q', '.');
		expect(await run()).toBe(status);
		expect(runs()).toBe(2);
	});

	it('takes back a stored pass when a fresh run gives no verdict', async () => {
		configure({ test: `echo run >> runs; [ -f node_modules/.broken ] || printf 'SF:src/price.ts\\n${full}end_of_record\\n' > lcov.info` });
		commit('a setup that can break');
		write('node_modules/x/index.js', '');
		expect(await run()).toBe(0);
		write('node_modules/.broken', '');
		expect(await run('--no-cache')).toBe(2);
		expect(await run()).toBe(2);
	});

	it('ignores a damaged entry and keeps at most 20', async () => {
		await run();
		fs.writeFileSync(path.join(repo, '.git/crap-check', stored()[0]), '{"checkedAt":');
		for (let i = 0; i < 30; i++) write(`.git/crap-check/verdict-${i}.json`, '{}');
		expect(await run()).toBe(0);
		expect(runs()).toBe(2);
		expect(stored()).toHaveLength(20);
		await run();
		expect(runs()).toBe(2); // the new one stayed
	});

	it('--no-run never answers from the store', async () => {
		await run();
		fs.writeFileSync(path.join(repo, 'lcov.info'), 'SF:src/price.ts\nDA:2,0\nend_of_record\n');
		expect(await run('--no-run')).toBe(1);
	});
});
