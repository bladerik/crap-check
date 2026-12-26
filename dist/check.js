/** The check itself: which functions the change touches, which tests to run for them, the verdict. */
import path from 'node:path';
import picomatch from 'picomatch';
import { checkChange, parseChange, scoredChanges } from './analyze.js';
import { baselinePath, readBaseline } from './baseline.js';
import { cacheKey, readVerdict, writeVerdict } from './cache.js';
import { collectCoverage } from './collect.js';
import { needsCoverage } from './compare.js';
import { CONFIG_FILE, coverageOutput, packageFor } from './config.js';
import { changedFiles, filesAt, gitCommonDir, mergeBase, uncommittedFiles } from './git.js';
import { jsonReport, markdownReport } from './report.js';
import { workingTree } from './workingTree.js';
/**
 * With `--ref`, sources and config come from that commit but tests run on the working tree.
 * Uncommitted code in the packages being checked (a test not yet committed, for example) would lend
 * the commit coverage it does not have, so refuse.
 */
function assertCommitted(root, config, options, sources) {
    const ref = options.ref;
    if (!ref)
        return;
    const roots = [...new Set(sources.flatMap((file) => packageFor(config, file)?.root ?? []))];
    // Sources, tests and fixtures all shape coverage; notes, docs and the config (read from the ref) cannot.
    const isDoc = picomatch(['**/*.{md,mdx,txt}'], { dot: true });
    const configFile = path.relative(root, path.resolve(root, options.config ?? CONFIG_FILE));
    const isReport = coverageOutput(config);
    const dirty = uncommittedFiles(root, ref, roots).filter((file) => !isDoc(file) && file !== configFile && !isReport(file));
    if (dirty.length === 0)
        return;
    const listed = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? ', …' : '');
    throw new Error(`uncommitted changes in ${roots.join(', ')} (${listed}): commit or stash them first; the tests run on the working tree`);
}
const filesOf = (verdicts) => [...new Set(verdicts.map((verdict) => verdict.file))];
/** Files with a verdict that coverage could still change. */
const pendingFiles = (result, threshold) => filesOf(result.verdicts.filter((verdict) => needsCoverage(verdict, threshold)));
/** The coverage of these repo-relative files only, as one run measured them; absent files stay absent. */
function coverageOfFiles(root, from, files, into) {
    for (const file of files) {
        const lines = from.get(path.resolve(root, file));
        if (lines)
            into.set(path.resolve(root, file), lines);
    }
}
/**
 * Runs tests only where coverage could change a verdict: first the package's `testFirst` (a narrow,
 * quick run) where it has one, then `test` for the files where something still fails. Each file is
 * judged by the coverage of the run that decided it: a file the first run settled keeps that run's
 * coverage, and only when its own package wrote a report (another package's tests reaching it do
 * not settle it); a file sent on gets the full run's coverage or, missing from it, none.
 */
async function measureLazily(tree, input, judge, pending) {
    const { repoRoot: root, config } = input;
    const full = new Set();
    const partial = new Set();
    const coverageOf = (file) => (full.has(file) ? 'full' : partial.has(file) ? 'partial' : 'none');
    const collect = (files, mode) => collectCoverage({ root, config, files, mode, run: true, tree });
    const first = pending.filter((file) => packageFor(config, file)?.testFirst);
    const narrow = first.length ? await collect(first, 'testFirst') : { coverage: new Map(), warnings: [], reported: [] };
    const failing = new Set(pendingFiles(judge({ coverage: narrow.coverage }), config.threshold));
    const reported = new Set(narrow.reported);
    for (const file of first)
        if (!failing.has(file) && reported.has(packageFor(config, file).root))
            partial.add(file);
    const coverage = new Map();
    coverageOfFiles(root, narrow.coverage, partial, coverage);
    const rest = pending.filter((file) => !partial.has(file));
    if (rest.length === 0)
        return { coverage, warnings: narrow.warnings, coverageOf };
    const wide = await collect(rest, 'test');
    for (const file of rest)
        full.add(file);
    coverageOfFiles(root, wide.coverage, rest, coverage);
    return { coverage, warnings: [...narrow.warnings, ...wide.warnings], unmeasured: wide.unmeasured, coverageOf };
}
/** Reads the changed files on both sides: base from git, head from the judged commit or the working tree. */
function readersFor(root, baseSha, ref, changes, tree) {
    const base = filesAt(root, baseSha, changes.map((change) => change.previousFile ?? change.file));
    const readBase = (file) => base.get(file);
    if (!ref)
        return { readBase, readCurrent: tree.read };
    const head = filesAt(root, ref, changes.map((change) => change.file));
    return { readBase, readCurrent: (file) => head.get(file) };
}
/** A check that needs tests: the stored result of the same code, or a fresh one, stored for next time. */
async function reuseOrRun(input, baseSha, options, run) {
    const root = input.repoRoot;
    const key = cacheKey(input, baseSha, options.ref);
    const stored = key && options.cache ? readVerdict(root, key) : undefined;
    if (stored)
        return stored;
    const result = await run();
    // Code edited or dependencies installed while the tests ran: the result belongs to neither state.
    if (key && cacheKey(input, baseSha, options.ref) === key)
        writeVerdict(root, key, result);
    return { result };
}
export async function runCheck(root, config, options) {
    const baseSha = mergeBase(root, options.base ?? config.base, options.ref);
    const changes = changedFiles(root, baseSha, options.ref);
    const tree = workingTree(root);
    const input = {
        repoRoot: root,
        config,
        changes,
        baseline: readBaseline(options.baselineFile ?? baselinePath(gitCommonDir(root), baseSha)),
        ...readersFor(root, baseSha, options.ref, scoredChanges(config, changes), tree)
    };
    const parsed = parseChange(input);
    const judge = (measured) => checkChange({ ...input, ...measured }, parsed);
    const judgeMeasured = (measured) => {
        const result = judge(measured);
        return { ...result, warnings: [...measured.warnings, ...result.warnings] };
    };
    // Judged at 0% coverage first: tests run only where coverage could change a verdict, so a copy
    // edit, a simple function or an old one that did not get more complex costs no test run.
    const atZero = judge({ coverage: new Map() });
    const touched = filesOf(atZero.verdicts);
    assertCommitted(root, config, options, touched);
    const pending = pendingFiles(atZero, config.threshold);
    const check = async () => {
        // Reads the reports on disk for every touched file: they cost nothing.
        if (!options.run)
            return { result: judgeMeasured(await collectCoverage({ root, config, files: touched, mode: 'test', run: false, tree })) };
        if (pending.length === 0)
            return { result: judgeMeasured({ coverage: new Map(), warnings: [], coverageOf: () => 'none' }) };
        return reuseOrRun(input, baseSha, options, async () => judgeMeasured(await measureLazily(tree, input, judge, pending)));
    };
    const { result, minutes } = await check();
    console.log(options.format === 'json' ? jsonReport(result, minutes) : markdownReport(result, config.threshold, minutes));
    if (result.failed)
        return 1;
    return result.incomplete ? 2 : 0;
}
