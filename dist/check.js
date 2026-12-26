/** The check itself: which functions the change touches, which tests to run for them, the verdict. */
import path from 'node:path';
import picomatch from 'picomatch';
import { checkChange, parseChange, scoredChanges, unscoredComponents } from './analyze.js';
import { baselinePath, readBaseline } from './baseline.js';
import { cacheKey, readVerdict, writeVerdict } from './cache.js';
import { collectCoverage } from './collect.js';
import { needsCoverage } from './compare.js';
import { CONFIG_FILE, coverageOutput, packageFor } from './config.js';
import { mergeCoverage } from './coverage.js';
import { changedFiles, filesAt, gitCommonDir, mergeBase, uncommittedFiles } from './git.js';
import { jsonReport, markdownReport } from './report.js';
import { testFolders } from './testFiles.js';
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
    const packages = new Set(sources.flatMap((file) => packageFor(config, file) ?? []));
    const roots = [...new Set([...packages].flatMap((pkg) => [pkg.root, ...testFolders(pkg)]))];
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
const pendingFiles = (result) => filesOf(result.verdicts.filter(needsCoverage));
/** The coverage of these repo-relative files only. */
const onlyFiles = (root, coverage, files) => new Map(files.map((file) => path.resolve(root, file)).flatMap((file) => (coverage.has(file) ? [[file, coverage.get(file)]] : [])));
const NOTHING = { coverage: new Map(), reports: new Map(), warnings: [], unmeasured: [] };
/**
 * Runs tests only where coverage could change a verdict: first the package's `testFirst` (a narrow,
 * quick run) where it has one, then `test` for the files where something still fails or whose own
 * package wrote no report. The last report of every package counts for every file, as with
 * `--no-run` afterwards; a file the first run settled also keeps the coverage that settled it.
 */
async function measureLazily(tree, input, judge, pending) {
    const { repoRoot: root, config } = input;
    const collect = async (files, mode) => files.length ? await collectCoverage({ root, config, files, mode, run: true, tree }) : NOTHING;
    const rootOf = (file) => packageFor(config, file).root;
    const first = pending.filter((file) => packageFor(config, file)?.testFirst);
    const narrow = await collect(first, 'testFirst');
    const failing = new Set(pendingFiles(judge({ coverage: narrow.coverage })));
    const settled = first.filter((file) => !failing.has(file) && narrow.reports.has(rootOf(file)));
    const rest = pending.filter((file) => !settled.includes(file));
    const wide = await collect(rest, 'test');
    const ranAgain = new Set(rest.map(rootOf));
    const last = [...[...narrow.reports].filter(([pkg]) => !ranAgain.has(pkg)).map(([, report]) => report), ...wide.reports.values()];
    const coverage = onlyFiles(root, last.reduce(mergeCoverage, new Map()), pending);
    return {
        coverage: mergeCoverage(coverage, onlyFiles(root, narrow.coverage, settled)),
        warnings: [...narrow.warnings, ...wide.warnings],
        unmeasured: wide.unmeasured,
        coverageOf: (file) => (rest.includes(file) ? 'full' : settled.includes(file) ? 'partial' : 'none')
    };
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
        ...readersFor(root, baseSha, options.ref, [...scoredChanges(config, changes), ...unscoredComponents(config, changes)], tree)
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
    const pending = pendingFiles(atZero);
    const check = async () => {
        // Reads the reports on disk for every touched file: they cost nothing.
        if (!options.run)
            return { result: judgeMeasured(await collectCoverage({ root, config, files: touched, mode: 'test', run: false, tree })) };
        if (pending.length === 0)
            return { result: judgeMeasured({ coverage: new Map(), warnings: [], coverageOf: () => 'none' }) };
        return reuseOrRun(input, baseSha, options, async () => judgeMeasured(await measureLazily(tree, input, judge, pending)));
    };
    const { result, minutes } = await check();
    console.log(options.format === 'json' ? jsonReport(result, minutes) : markdownReport(result, minutes));
    if (result.failed)
        return 1;
    return result.incomplete ? 2 : 0;
}
