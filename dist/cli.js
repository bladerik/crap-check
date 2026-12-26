#!/usr/bin/env node
/**
 * crap-check [check]   CRAP of the functions changed against the base branch; exit 1 on a failure.
 * crap-check --all     The worst functions of the whole project.
 * crap-check baseline  Store the CRAP of every function at HEAD, for later checks against it.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { measureFile } from './analyze.js';
import { parseArgs, USAGE } from './args.js';
import { baselinePath, writeBaseline } from './baseline.js';
import { runCheck } from './check.js';
import { collectCoverage } from './collect.js';
import { loadConfig, packageFor } from './config.js';
import { fileAt, gitCommonDir, headSha, repoRoot } from './git.js';
import { sweepReport, topReport } from './report.js';
import { sourceFileFilter } from './tiers.js';
import { version } from './version.js';
import { workingTree } from './workingTree.js';
/** Every function of the project; packages that wrote no coverage report are left out and listed. */
async function measureAll(root, config, run) {
    const tree = workingTree(root);
    const isSource = sourceFileFilter(config);
    const files = tree.tracked().filter((file) => isSource(file) && packageFor(config, file));
    const { coverage, warnings, unmeasured } = await collectCoverage({ root, config, files, mode: 'testAll', run, tree });
    const measured = files.filter((file) => !unmeasured.includes(packageFor(config, file)?.root ?? ''));
    const functions = measured.flatMap((file) => measureFile(root, file, tree.read(file) ?? '', coverage));
    return { functions, warnings, unmeasured };
}
async function runBaseline(root, config, options) {
    const { functions, warnings, unmeasured } = await measureAll(root, config, options.run);
    if (unmeasured.length) {
        for (const warning of warnings)
            console.error(`Warning: ${warning}`);
        console.error(`crap-check: no baseline written: ${unmeasured.join(', ')} wrote no coverage report`);
        return 2;
    }
    const baseline = { sha: headSha(root), createdAt: new Date().toISOString(), files: {} };
    for (const fn of functions) {
        (baseline.files[fn.file] ??= []).push({ name: fn.name, bodyHash: fn.bodyHash, complexity: fn.complexity, crap: fn.crap });
    }
    const target = options.output ?? baselinePath(gitCommonDir(root), baseline.sha);
    writeBaseline(target, baseline);
    for (const warning of warnings)
        console.error(`Warning: ${warning}`);
    console.log(`Baseline for ${baseline.sha.slice(0, 12)}: ${functions.length} functions -> ${target}`);
    return 0;
}
async function runAll(root, config, options) {
    const { functions, warnings, unmeasured } = await measureAll(root, config, options.run);
    const { failOver } = options;
    console.log(failOver === undefined ? topReport(functions, options.limit) : sweepReport(functions, failOver));
    if (unmeasured.length)
        console.log(`\nNot measured (no coverage report, left out): ${unmeasured.join(', ')}`);
    for (const warning of warnings)
        console.error(`Warning: ${warning}`);
    if (failOver !== undefined && functions.some((fn) => fn.crap > failOver))
        return 1;
    if (failOver !== undefined && functions.length + unmeasured.length === 0)
        throw new Error('--fail-over found no function to judge: check "include", "exclude" and "packages"');
    return unmeasured.length ? 2 : 0;
}
/** A programming error inside crap-check, not a usage, git or config problem it reports itself. */
const isInternal = (error) => error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || !(error instanceof Error);
export async function main(argv) {
    try {
        const options = parseArgs(argv);
        if (options.command === 'help' || options.command === 'version') {
            console.log(options.command === 'help' ? USAGE : version());
            return 0;
        }
        const root = repoRoot(process.cwd());
        const ref = options.ref;
        const config = loadConfig(root, options.config, ref ? (file) => fileAt(root, ref, file) : undefined);
        if (options.strict)
            config.strict = true;
        if (options.command === 'baseline')
            return await runBaseline(root, config, options);
        return options.all ? await runAll(root, config, options) : await runCheck(root, config, options);
    }
    catch (error) {
        console.error(`crap-check: ${error instanceof Error ? error.message : String(error)}`);
        if (isInternal(error)) {
            console.error(error instanceof Error ? error.stack : '');
            console.error('This is a bug in crap-check. Please report it with a small reproduction: https://github.com/bladerik/crap-check/issues');
        }
        return 2;
    }
}
const invokedDirectly = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invokedDirectly)
    process.exitCode = await main(process.argv.slice(2));
