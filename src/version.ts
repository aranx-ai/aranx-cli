declare const __ARANX_VERSION__: string | undefined;

/** The package version. The build replaces __ARANX_VERSION__; `pnpm dev` runs show "dev". */
export const VERSION: string = typeof __ARANX_VERSION__ === 'string' ? __ARANX_VERSION__ : 'dev';

export const USER_AGENT = `aranx-cli/${VERSION} node/${process.versions.node}`;
