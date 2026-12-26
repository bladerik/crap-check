/** The files of the working tree, each read at most once per run. */
import fs from 'node:fs';
import path from 'node:path';
import { trackedFiles } from './git.js';

export type WorkingTree = {
	/** Text of a repo-relative file, undefined when it does not exist. */
	read: (file: string) => string | undefined;
	/** All tracked repo-relative files. */
	tracked: () => string[];
};

export function workingTree(root: string): WorkingTree {
	const texts = new Map<string, string | undefined>();
	let tracked: string[] | undefined;
	const readText = (file: string) => {
		const absolute = path.resolve(root, file);
		return fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : undefined;
	};
	return {
		read: (file) => {
			if (!texts.has(file)) texts.set(file, readText(file));
			return texts.get(file);
		},
		tracked: () => (tracked ??= trackedFiles(root))
	};
}
