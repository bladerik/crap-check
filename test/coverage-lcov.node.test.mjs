import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { looksSourceMapped, parseLcov } from '../src/coverage.ts';

function collectCoverage() {
	// Run outside the repository so Node reports coverage for the fixture.
	const root = mkdtempSync(join(tmpdir(), 'crap-check-lcov-'));
	try {
		const file = join(root, 'coverage-lcov.fixture.mjs');
		// Node excludes the test entry itself from coverage by default.
		const entry = join(root, 'coverage-lcov.entry.mjs');
		copyFileSync(new URL('./fixtures/coverage-lcov.fixture.mjs', import.meta.url), file);
		copyFileSync(new URL('./fixtures/coverage-lcov.entry.mjs', import.meta.url), entry);
		const source = readFileSync(file, 'utf8');
		const lcov = execFileSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-reporter=lcov', '--', entry], {
			cwd: root,
			encoding: 'utf8',
			// Run a fresh test runner, not another worker of this test runner.
			env: { ...process.env, NODE_TEST_CONTEXT: undefined }
		});
		return { source, lines: parseLcov(lcov, root).get(file) };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const { source, lines } = collectCoverage();
const sourceLines = source.split(/\r?\n/);
assert.ok(lines, 'expected an LCOV record for the fixture');
const blankRows = [...lines].filter(([line]) => sourceLines[line - 1] === '');
assert.ok(blankRows.length / lines.size > 0.1, 'expected enough real blank-line DA rows to exercise the old heuristic');

test('accepts aligned node:test LCOV that lists blank lines', () => {
	assert.equal(looksSourceMapped(source, lines), true, 'LCOV reproduction: false source mismatch on Node coverage');
});

test('still rejects sparse blank-line coverage and coverage past the end', () => {
	const sparse = new Map(blankRows).set(1, 1);
	assert.equal(looksSourceMapped(source, sparse), false);
	const pastEnd = new Map(lines);
	pastEnd.delete(1);
	pastEnd.set(sourceLines.length + 1, 1);
	assert.equal(looksSourceMapped(source, pastEnd), false);
});
