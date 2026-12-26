/** `crap.config.json` at the repository root, with defaults for everything but the packages. */
import fs from 'node:fs';
import path from 'node:path';
export const CONFIG_FILE = 'crap.config.json';
export const DEFAULTS = {
    threshold: 30,
    strict: false,
    base: 'origin/main',
    // One at a time: a test runner already uses every core, and suites may share a port or a database.
    concurrency: 1,
    include: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/coverage/**',
        '**/*.d.ts',
        '**/*.{test,spec}.*',
        '**/__tests__/**',
        '**/tests/**',
        '**/test/**',
        '**/_generated/**',
        '**/*.config.*'
    ],
    reviewTiers: []
};
/**
 * Reads the config. `readText` overrides where it comes from: with `--ref` it is the judged commit,
 * so an uncommitted config edit cannot change the verdict.
 */
export function loadConfig(repoRoot, file = CONFIG_FILE, readText) {
    const configPath = path.resolve(repoRoot, file);
    // At a ref the file is looked up by its repo-relative path, also when given as an absolute one.
    const text = readText ? readText(path.relative(repoRoot, configPath)) : fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : undefined;
    const raw = text === undefined ? {} : JSON.parse(text);
    const config = { ...DEFAULTS, packages: [{ root: '.', coverage: 'coverage/lcov.info' }], ...raw };
    if (raw.exclude && raw.excludeDefaults !== false)
        config.exclude = [...DEFAULTS.exclude, ...raw.exclude];
    if (!Array.isArray(config.packages) || config.packages.length === 0) {
        throw new Error(`${file}: "packages" must list at least one package`);
    }
    for (const { threshold } of [config, ...config.packages]) {
        if (threshold !== undefined && !(typeof threshold === 'number' && threshold > 0))
            throw new Error(`${file}: "threshold" must be a number over 0`);
    }
    if (!Number.isInteger(config.concurrency) || config.concurrency < 1) {
        throw new Error(`${file}: "concurrency" must be a whole number from 1`);
    }
    return config;
}
/** The package a repo-relative file belongs to: the one with the longest matching root. */
export function packageFor(config, file) {
    const normalized = (root) => (root === '.' || root === '' ? '' : `${root.replace(/\/+$/, '')}/`);
    return [...config.packages]
        .sort((a, b) => normalized(b.root).length - normalized(a.root).length)
        .find((pkg) => file.startsWith(normalized(pkg.root)));
}
/** The CRAP limit for a repo-relative file: its package's own, or the global one. */
export const thresholdFor = (config, file) => packageFor(config, file)?.threshold ?? config.threshold;
/**
 * The coverage reports the check itself writes (and, when a report sits in its own folder, that
 * folder): left over from the last run, they must not stop the next one. Paths are repo-relative.
 */
export function coverageOutput(config) {
    const outputs = config.packages.map((pkg) => {
        const root = path.posix.join(pkg.root.replace(/\/+$/, ''));
        const report = path.posix.join(root, pkg.coverage);
        const folder = path.posix.dirname(report);
        return { report, folder: folder === root ? undefined : `${folder}/` };
    });
    return (file) => outputs.some(({ report, folder }) => file === report || (folder !== undefined && file.startsWith(folder)));
}
