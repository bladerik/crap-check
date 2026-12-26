/** The pre-push hook printed in the README, run as it stands there. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { commit, git, repo, write } from './repo.js';

const readme = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const hook = /```sh\n(#!\/bin\/sh\n[\s\S]*?)```/.exec(readme)![1];

/** Pushes `sha` through the hook with only the system's commands on PATH: no global crap-check. */
const push = (sha: string, env: object = {}) => {
	const { status, stdout, stderr } = spawnSync('sh', ['.git/pre-push'], {
		cwd: repo,
		input: `refs/heads/feature ${sha} refs/heads/feature ${'0'.repeat(40)}\n`,
		env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...env },
		encoding: 'utf8'
	});
	return { status, text: stdout + stderr };
};
const install = (script: string) => {
	write('node_modules/.bin/crap-check', `#!/bin/sh\n${script}\n`);
	fs.chmodSync(path.join(repo, 'node_modules/.bin/crap-check'), 0o755);
};
const head = () => git('rev-parse', 'HEAD').trim();

describe('the pre-push hook from the README', () => {
	beforeEach(() => write('.git/pre-push', hook));

	it('skips with a message where crap-check is not installed, and refuses with CRAP_CHECK_REQUIRED=1', () => {
		expect(push(head())).toEqual({ status: 0, text: 'crap-check is not installed; skipping the CRAP check.\n' });
		const refused = push(head(), { CRAP_CHECK_REQUIRED: '1' });
		expect(refused.status).toBe(1);
		expect(refused.text).toContain('install the dependencies');
		expect(push(head(), { CRAP_CHECK_REQUIRED: '1', CRAP_CHECK_SKIP: '1' }).status).toBe(0);
	});

	it('judges the pushed commit and passes its exit code on', () => {
		install('echo "$@"; exit 1');
		expect(push(head(), { CRAP_CHECK_REQUIRED: '1' })).toEqual({ status: 1, text: `--ref ${head()}\n` });
		install('exit 0');
		expect(push(head()).status).toBe(0);
	});

	it('refuses a commit that is not checked out, and lets a deletion through', () => {
		install('exit 0');
		const before = head();
		write('note.md', 'x');
		commit('next');
		expect(push(before)).toMatchObject({ status: 1, text: expect.stringContaining('is not checked out') });
		expect(push('0'.repeat(40)).status).toBe(0);
	});
});
