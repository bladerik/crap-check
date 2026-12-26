/**
 * Which tracked files are a package's tests: its own, and those in other folders that a glob of
 * its `tests` names, such as `packages/cli/test/**` or `../lib/test/**`.
 */
import path from 'node:path';
import picomatch from 'picomatch';
import { packageFor, type Config, type PackageConfig } from './config.js';

const inFolder = (file: string, folder: string) => {
	const from = path.posix.relative(folder, file);
	return from !== '..' && !from.startsWith('../');
};

/** The folder a glob names before its first wildcard, repo-relative: the package root for `**` globs. */
const startOf = (pkg: PackageConfig, glob: string) => path.posix.join(pkg.root, picomatch.scan(glob).base);

/** The folders in the repository that the package's `tests` globs name, repo-relative. */
export const testFolders = (pkg: PackageConfig): string[] =>
	(pkg.tests ?? []).map((glob) => startOf(pkg, glob)).filter((folder) => inFolder(folder, '.'));

/**
 * Whether a file outside the package is one of its tests. A test of another package needs a glob
 * that starts in that package: `**` at the root does not collect the tests of every package.
 */
function testsOutside(config: Config, pkg: PackageConfig): (file: string) => boolean {
	const globs = (pkg.tests ?? []).map((glob) => ({ matches: picomatch(glob, { dot: true }), start: startOf(pkg, glob) }));
	return (file) => {
		const named = globs.filter(({ matches }) => matches(path.posix.relative(pkg.root, file)));
		if (named.length === 0) return false;
		const owner = packageFor(config, file);
		return !owner || named.some(({ start }) => inFolder(start, owner.root));
	};
}

/** The files to search for the package's tests: everything in the package, and its tests elsewhere. */
export function filesWithTests(config: Config, pkg: PackageConfig, tracked: string[]): string[] {
	const isOutsideTest = testsOutside(config, pkg);
	return tracked.filter((file) => packageFor(config, file) === pkg || isOutsideTest(file));
}
