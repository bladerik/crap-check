/** Which files count, and which review tier a change suggests. */
import picomatch from 'picomatch';
import { isComponent } from './components.js';
import type { Config, ReviewTier } from './config.js';

const matcher = (globs: string[]) => picomatch(globs, { dot: true });

/** Component files that would be scored if `include` named them. */
export function unscoredComponentFilter(config: Pick<Config, 'include' | 'exclude'>): (file: string) => boolean {
	const included = matcher(config.include);
	const excluded = matcher(config.exclude);
	return (file) => isComponent(file) && !included(file) && !excluded(file);
}

/** Files the CRAP check looks at: included and not excluded. */
export function sourceFileFilter(config: Pick<Config, 'include' | 'exclude'>): (file: string) => boolean {
	const included = matcher(config.include);
	const excluded = matcher(config.exclude);
	return (file) => included(file) && !excluded(file);
}

/**
 * The first (most demanding) tier with a glob matching any changed file, also a file that is not
 * scored: a workflow, a config file or a test needs a review when a tier names it.
 */
export function suggestTier(changedFiles: string[], tiers: ReviewTier[]): ReviewTier | undefined {
	return tiers.find((tier) => {
		const matches = matcher(tier.paths);
		return changedFiles.some((file) => matches(file));
	});
}
