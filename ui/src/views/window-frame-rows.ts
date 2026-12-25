import { t } from '../i18n/index.js';
import { windowFrame } from '../state/window-frame.js';
import { toggleRow } from './settings-rows.js';

/**
 * Preferences, Appearance: "Use the system title bar", on Linux and macOS.
 * Off (the default) the app draws its own (Linux) or has the overlay title
 * bar (macOS); on, the window manager's frame comes back at once (Linux), or
 * from the next start where nothing could draw it now (GNOME on Wayland,
 * `nextStart`), and macOS's standard title bar from the next start.
 * `rerender` redraws the page after the switch.
 */
export function windowFrameRows(rerender: () => void): unknown[] {
    const frame = windowFrame();
    if (!frame?.available) return [];
    return [
        toggleRow({
            title: t('Use the system title bar'),
            subtitle:
                frame.platform === 'macos' || frame.nextStart
                    ? t("The system's own frame instead of the app's. From the next start.")
                    : t("The system's own frame instead of the app's."),
            checked: frame.systemTitleBar,
            cls: 'system-title-bar',
            onChange: (on) => void frame.setSystemTitleBar(on).then(rerender, rerender),
        }),
    ];
}
