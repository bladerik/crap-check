import { strictEqual } from 'node:assert';
import { test } from 'node:test';
import { increment } from './coverage-lcov.fixture.mjs';

test('increments a number', () => {
	strictEqual(increment(1), 2);
});
