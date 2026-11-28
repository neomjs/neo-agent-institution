/**
 * Theme names used by the Fleet shell and detached Widget.
 * @module AgentOS.fleet.themePreference
 */

export const FLEET_THEME_STORAGE_KEY = 'agentosTheme';

/**
 * @summary Resolves a registered Fleet theme from a current or legacy scheme name.
 * @param {String|null} theme Saved preference or Widget query parameter.
 * @returns {String|null}
 */
export function resolveFleetTheme(theme) {
    const scheme = typeof theme === 'string' && /^neo-theme-(?:neo|fleet)-(dark|light)$/.exec(theme)?.[1];

    return scheme ? `neo-theme-fleet-${scheme}` : null
}

/**
 * @summary Writes a Neo scheme name so older installed Fleet builds can still read the preference.
 * @param {String|null} theme Current or legacy Fleet theme name.
 * @returns {String|null}
 */
export function serializeFleetTheme(theme) {
    return resolveFleetTheme(theme)?.replace('neo-theme-fleet-', 'neo-theme-neo-') ?? null
}
