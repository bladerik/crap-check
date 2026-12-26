import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The version of this installation, from its package.json. */
export function version(): string {
	const manifest = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
	return (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }).version;
}
