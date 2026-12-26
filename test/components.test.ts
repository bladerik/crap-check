/** Functions in the scripts of component files: found on their original lines, scored, or reported as not scored. */
import { describe, expect, it } from 'vitest';
import { componentCode } from '../src/components.js';
import { findFunctions } from '../src/functions.js';
import { branchy, commit, configure, output, run, write } from './repo.js';

const at = (file: string, text: string) => findFunctions(file, text).map((fn) => `${fn.name}:${fn.startLine}-${fn.endLine} cc${fn.complexity}`);

describe('functions in component files', () => {
	it('reads both Svelte scripts and leaves the template out', () => {
		const text = `<script module lang="ts" generics="T extends Record<string, number>">
	export const first = <T,>(list: T[]) => list[0] ?? null
</script>
<script lang="ts">
	(globalThis as any).ready = true;
	function pick(a: number) {
		return a > 1 ? 'x' : 'y';
	}
</script>

<button onclick={() => (open ? close() : show())}>{open && 'Ž 🎉'}</button>
<style> .a > b { color: red } </style>
`;
		expect(at('src/Menu.svelte', text)).toEqual(['first:2-2 cc2', 'pick:6-8 cc2']);
		const code = componentCode('src/Menu.svelte', text);
		expect(code).toHaveLength(text.length);
		expect(code.indexOf('function pick')).toBe(text.indexOf('function pick'));
	});

	it('reads Vue scripts, JSX included, and skips what is no code', () => {
		expect(
			at(
				'src/Card.vue',
				`<!-- <script>function old() {}</script> -->
<template><p>{{ a ? b : c }}</p></template>
<script type="application/ld+json">{ "a": "function no() {}" }</script>
<script src="./shared.js" />
<script lang="coffee">square = (x) -> x * x</script>
<script setup lang="tsx">
const render = () => <b title="</b>">{open ? 1 : 2}</b>;
const load = async () => { if (a) await b(); };
</script >`
			)
		).toEqual(['render:7-7 cc2', 'load:8-8 cc2']);
	});

	it('reads the Astro frontmatter and scripts, with Windows line ends too', () => {
		const text = `---\nconst title = (post) => post.title || 'none';\nif (!title) return Astro.redirect('/');\n---\n<h1>{posts.map((p) => p.x)}</h1>\n<script>\n  function track() {\n    send();\n  }\n</script>\n`;
		const expected = ['title:2-2 cc2', 'track:7-9 cc1'];
		expect(at('src/pages/index.astro', text)).toEqual(expected);
		expect(at('src/pages/index.astro', text.replace(/\n/g, '\r\n'))).toEqual(expected);
		expect(at('src/pages/plain.astro', '<p>{a ? b : c}</p>')).toEqual([]);
	});
});

describe('a changed component file', () => {
	const component = `<script>\n${branchy.replace(/^export /, '')}</script>\n\n<p>{price('pro', 1)}</p>\n`;
	const include = ['**/*.ts', '**/*.svelte'];

	it('is scored when "include" names it, by the coverage of its original lines', async () => {
		configure({}, { include });
		write('src/Price.svelte', component);
		commit('component');
		expect(await run('--no-run')).toBe(1);
		expect(output.join('\n')).toContain('| 42.0 | 6 | 0% | `src/Price.svelte:2` price | ✗ new: new function over 30 |');
		write('lcov.info', 'SF:src/Price.svelte\nDA:3,1\nDA:4,1\nDA:5,1\nDA:9,1\nend_of_record\n');
		expect(await run('--no-run')).toBe(0);
		expect(output.join('\n')).toContain('| 6.0 | 6 | 100% | `src/Price.svelte:2` price | ✓ new |');
		expect(output.join('\n')).not.toContain('Not scored');
	});

	it('is mentioned when it is not scored, only for a change in its functions', async () => {
		write('src/Price.svelte', component);
		write('src/Plain.vue', '<template><p>a</p></template>\n<script>const a = 1;</script>\n');
		write('src/_generated/Icon.svelte', component);
		commit('components');
		const line = 'Not scored: changed functions in 1 component file(s) (`src/Price.svelte`). Name their extension in "include" to score them.';
		expect(await run('--no-run')).toBe(0);
		expect(output.join('\n')).toContain(line);
		expect(await run('--no-run', '--ref', 'HEAD')).toBe(0);
		expect(output.join('\n')).toContain(line);
		expect(await run('--no-run', '--json')).toBe(0);
		expect(JSON.parse(output[0])).toMatchObject({ unscored: ['src/Price.svelte'] });
		write('src/Price.svelte', component.replace('<p>', '<p class="x">'));
		expect(await run('--no-run', '--base', 'HEAD')).toBe(0);
		expect(output.join('\n')).not.toContain('Not scored');
	});
});
