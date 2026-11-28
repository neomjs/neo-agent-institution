import {resolveStartTheme} from '../../../../node_modules/neo.mjs/src/util/Theme.mjs';
import Viewport from './view/Viewport.mjs';

export const onStart = () => {
    const config    = Neo.windowConfigs?.[Neo.bootingWindowId] || Neo.config,
          requested = new URLSearchParams(config.url?.search).get('theme'),
          migrated  = requested?.replace(/^neo-theme-neo-(dark|light)$/, 'neo-theme-fleet-$1'),
          theme     = config.themes.includes(migrated) ? migrated : resolveStartTheme(config);

    return Neo.app({
        appThemeFolder: 'agentos',
        mainView      : {module: Viewport, theme},
        name          : 'AgentOSWidget'
    })
};
