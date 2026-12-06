import pkg from '../package.json' with { type: 'json' }

/** Set by scripts/build.ts from ETHMETAL_VERSION, for builds that aren't package.json's version. */
declare const ETHMETAL_BUILD_VERSION: string | undefined

/**
 * ethmetal's version: package.json's, or the one a build was stamped with (a
 * beta's, like 0.2.0-beta.7). `typeof` keeps it safe when nothing stamped it.
 */
export const VERSION: string = typeof ETHMETAL_BUILD_VERSION === 'string' ? ETHMETAL_BUILD_VERSION : pkg.version

/** Set by scripts/build.ts: true for release builds (`bun run build:all`), false for the rest. */
declare const ETHMETAL_RELEASE_BUILD: boolean | undefined

/**
 * Whether this is a release build. The rest are dev builds: `bun run build`,
 * and ethmetal run from source (`bun run dev`). Those keep their data in
 * ~/.ethmetal-dev, apart from an installed ethmetal's ~/.ethmetal.
 */
export const RELEASE_BUILD: boolean = typeof ETHMETAL_RELEASE_BUILD === 'boolean' && ETHMETAL_RELEASE_BUILD
