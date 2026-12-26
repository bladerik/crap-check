/** The files of the working tree, each read at most once per run. */
import fs from 'node:fs';
import path from 'node:path';
import { trackedFiles } from './git.js';
export function workingTree(root) {
    const texts = new Map();
    let tracked;
    const readText = (file) => {
        const absolute = path.resolve(root, file);
        return fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : undefined;
    };
    return {
        read: (file) => {
            if (!texts.has(file))
                texts.set(file, readText(file));
            return texts.get(file);
        },
        tracked: () => (tracked ??= trackedFiles(root))
    };
}
