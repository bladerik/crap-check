/**
 * Component files (.svelte, .vue, .astro) read as TypeScript: everything outside their script
 * blocks and the Astro frontmatter becomes spaces, so each function keeps its line and column.
 * Expressions in the template are not code here, so nothing scores them.
 */

export const isComponent = (file: string) => /\.(svelte|vue|astro)$/i.test(file);

/** An HTML comment (skipped, with any script in it) or a script element: its attributes, its code, its closing tag. */
const SCRIPT = /<!--[\s\S]*?-->|<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)(?:\/>|(?<!\/)>([\s\S]*?)(<\/script\s*>))/gi;

/** The code between the `---` lines an Astro file starts with. */
const FRONTMATTER = /^(\s*---)([\s\S]*?)\r?\n[ \t]*---/;

const blank = (text: string) => text.replace(/./g, ' ');

const attribute = (attributes: string, name: string) =>
	new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?([^"'\\s]+)`, 'i').exec(attributes)?.[1].toLowerCase();

/** Not data (`application/ld+json`, an import map), and in a language the TypeScript parser reads. */
const isCode = (attributes: string) =>
	/^(module|ts|(text|application)\/(java|type)script)$/.test(attribute(attributes, 'type') ?? 'module') &&
	/^([jt]sx?|(java|type)script)$/.test(attribute(attributes, 'lang') ?? 'ts');

type Block = { start: number; code: string };

function scriptBlocks(text: string, from: number): Block[] {
	return [...text.slice(from).matchAll(SCRIPT)]
		.filter(([, attributes, code]) => code !== undefined && isCode(attributes))
		.map(({ index, 0: element, 2: code, 3: closing }) => ({ start: from + index + element.length - closing.length - code.length, code }));
}

function codeBlocks(file: string, text: string): Block[] {
	const frontmatter = /\.astro$/i.test(file) ? FRONTMATTER.exec(text) : null;
	if (!frontmatter) return scriptBlocks(text, 0);
	return [{ start: frontmatter[1].length, code: frontmatter[2] }, ...scriptBlocks(text, frontmatter[0].length)];
}

/** The TypeScript of a component file, every character on its original line and column. */
export function componentCode(file: string, text: string): string {
	let code = '';
	for (const block of codeBlocks(file, text)) {
		// The `;` keeps the end of one script and the start of the next two statements.
		code += blank(text.slice(code.length, block.start)).replace(/ $/, code ? ';' : ' ') + block.code;
	}
	return code + blank(text.slice(code.length));
}

/** Whether a script of the component is written with JSX, which TypeScript must know to parse it. */
export const usesJsx = (text: string) => /<script\b[^>]*\slang\s*=\s*["']?[jt]sx\b/i.test(text);
