/** A throwaway git repository per test: a base branch `main`, the branch `feature` on top, the CLI run inside. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { main } from '../src/cli.js';

export let repo: string;
export let cwd: string;
export let output: string[];

export const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
export const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
	fs.writeFileSync(path.join(repo, file), text);
};
export const commit = (message: string) => {
	git('add', '-A');
	git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', message);
};
export const run = (...args: string[]) => {
	output = [];
	return main(args);
};

export const simple = 'export function add(a, b) {\n\treturn a + b;\n}\n';
export const branchy = `export function price(plan, seats, coupon) {
	if (plan === 'pro' && seats > 10) return 1;
	if (coupon || seats === 0) return 2;
	return seats > 5 ? 3 : 4;
}
`;
/** LCOV lines (for printf) that cover {@link branchy} completely. */
export const full = 'DA:2,1\\nDA:3,1\\nDA:4,1\\n';

/** The config with one package at the root, or with these packages. */
export const configure = (pkg: object | object[], rest: object = {}) =>
	write('crap.config.json', JSON.stringify({ base: 'main', packages: Array.isArray(pkg) ? pkg : [{ root: '.', coverage: 'lcov.info', ...pkg }], ...rest }));

beforeEach(() => {
	repo = fs.mkdtempSync(path.join(os.tmpdir(), 'crap-check-'));
	git('init', '-q', '-b', 'main');
	configure({});
	write('src/add.ts', simple);
	write('lcov.info', 'SF:src/add.ts\nDA:2,1\nend_of_record\n');
	commit('base');
	git('checkout', '-qb', 'feature');
	cwd = process.cwd();
	process.chdir(repo);
	vi.spyOn(console, 'log').mockImplementation((text: string) => void output.push(text));
	vi.spyOn(console, 'error').mockImplementation((text: string) => void output.push(text));
});

afterEach(() => {
	process.chdir(cwd);
	vi.restoreAllMocks();
	fs.rmSync(repo, { recursive: true, force: true });
});
