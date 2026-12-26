/** The result as a Markdown table (for the terminal and a pull request) or JSON. */
import type { CheckResult } from './analyze.js';
import type { Measured, Verdict } from './compare.js';

const percent = (coverage: number) => `${Math.round(coverage * 100)}%`;

function crapCell(verdict: Verdict): string {
	const base = verdict.base?.crap;
	return base === undefined ? verdict.crap.toFixed(1) : `${base.toFixed(1)} → ${verdict.crap.toFixed(1)}`;
}

function resultCell(verdict: Verdict): string {
	if (verdict.status === 'warn') return `⚠ ${verdict.kind}: let through`;
	if (verdict.status === 'unmeasured') return `? ${verdict.kind}: not measured (no coverage report)`;
	const icon = verdict.status === 'ok' ? '✓' : '✗';
	return verdict.reason ? `${icon} ${verdict.kind}: ${verdict.reason}` : `${icon} ${verdict.kind}`;
}

/** The limits these functions were judged against: `30`, or `10 and 30` when packages differ. */
const limitsOf = (verdicts: Verdict[]) => [...new Set(verdicts.map((verdict) => verdict.threshold))].sort((a, b) => a - b).join(' and ');

/** Old functions over the threshold that passed because they did not get more complex. */
function letThroughLines(verdicts: Verdict[]): string[] {
	const warned = verdicts.filter((verdict) => verdict.status === 'warn');
	if (warned.length === 0) return [];
	return [
		'',
		`Let through, not blocked: ${warned.length} existing function(s) over CRAP ${limitsOf(warned)} that did not get more complex. Tell the user; a test is the fix.`,
		...warned.map((verdict) => `- \`${escapeCell(`${verdict.file}:${verdict.startLine}`)}\` ${escapeCell(verdict.name)}: ${verdict.reason}`)
	];
}

const escapeCell = (text: string) => text.replace(/\|/g, '\\|');

function row(verdict: Verdict): string {
	const where = `\`${escapeCell(`${verdict.file}:${verdict.startLine}`)}\` ${escapeCell(verdict.name)}`;
	const measured = verdict.status !== 'unmeasured' && verdict.measured !== false;
	const crap = measured ? crapCell(verdict) : '–';
	return `| ${crap} | ${verdict.complexity} | ${measured ? percent(verdict.coverage) : '–'} | ${where} | ${resultCell(verdict)} |`;
}

const listed = (files: string[]) => files.slice(0, 5).map((file) => `\`${file}\``).join(', ') + (files.length > 5 ? ', …' : '');

const unscoredLine = (files: string[]) =>
	`Not scored: changed functions in ${files.length} component file(s) (${listed(files)}). Name their extension in "include" to score them.`;

function tierLine(result: CheckResult): string {
	if (!result.tier) return 'Suggested review: none (no configured area touched)';
	const effort = result.tier.effort ? `, ${result.tier.effort}` : '';
	const note = result.tier.note ? `. ${result.tier.note}` : '';
	return `Suggested review: **${result.tier.name}**, ${result.tier.reviewers} reviewer(s)${effort}${note}`;
}

const ago = (minutes: number) => (minutes < 1 ? 'less than a minute ago' : minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`);

/** `minutes`: the age of a stored result, when no tests ran this time. */
export function markdownReport(result: CheckResult, minutes?: number): string {
	const lines: string[] = [];
	if (result.verdicts.length === 0) {
		lines.push('No changed JavaScript or TypeScript functions.');
	} else {
		lines.push('| CRAP | CC | Cov | Function | Result |', '| ---: | ---: | ---: | --- | --- |');
		lines.push(...result.verdicts.map(row));
		const failed = result.verdicts.filter((verdict) => verdict.status === 'fail').length;
		const warned = result.verdicts.filter((verdict) => verdict.status === 'warn').length;
		const unmeasured = result.verdicts.filter((verdict) => verdict.status === 'unmeasured').length;
		const notMeasured = unmeasured ? `, ${unmeasured} not measured` : '';
		const byComplexity = result.verdicts.filter((verdict) => verdict.measured === false).length;
		const withoutTests = byComplexity ? ` ${byComplexity} decided by complexity alone, without running tests.` : '';
		lines.push(
			'',
			`${result.verdicts.length} function(s) checked against CRAP ${limitsOf(result.verdicts)}: ${failed} failed, ${warned} let through${notMeasured}.${withoutTests}`
		);
		if (unmeasured) lines.push('', 'Not measured: fix the test setup (see the warning below) and run again; the check exits 2 until then.');
		lines.push(...letThroughLines(result.verdicts));
	}
	if (result.unscored.length) lines.push('', unscoredLine(result.unscored));
	lines.push('', tierLine(result));
	for (const warning of result.warnings) lines.push('', `Warning: ${warning}`);
	if (minutes !== undefined) lines.push('', `Same code checked ${ago(minutes)}: this is that result, no tests ran now (--no-cache runs them again).`);
	return lines.join('\n');
}

export function jsonReport(result: CheckResult, minutes?: number): string {
	return JSON.stringify({ ...result, checkedMinutesAgo: minutes }, null, 2);
}

const worstFirst = (functions: Measured[]) => [...functions].sort((a, b) => b.crap - a.crap);

function measuredTable(functions: Measured[]): string[] {
	const lines = ['| CRAP | CC | Cov | Function |', '| ---: | ---: | ---: | --- |'];
	for (const fn of functions) {
		lines.push(`| ${fn.crap.toFixed(1)} | ${fn.complexity} | ${percent(fn.coverage)} | \`${escapeCell(`${fn.file}:${fn.startLine}`)}\` ${escapeCell(fn.name)} |`);
	}
	return lines;
}

/** `--all`: the worst functions of the project, like a classic CRAP report. */
export function topReport(functions: Measured[], limit: number): string {
	const worst = worstFirst(functions).slice(0, limit);
	return [...measuredTable(worst), '', `${worst.length} of ${functions.length} functions, worst first.`].join('\n');
}

/** `--all --fail-over`: every function over the limit, however many. */
export function sweepReport(functions: Measured[], failOver: number): string {
	const over = worstFirst(functions.filter((fn) => fn.crap > failOver));
	const summary = `${over.length} of ${functions.length} functions are over CRAP ${failOver}.`;
	return over.length ? [...measuredTable(over), '', summary].join('\n') : summary;
}
