import { html } from 'lit';
import { t } from '../../i18n/index.js';
import { rememberEmoji } from '../../state/emoji-recents.js';
import { registerDialog } from './registry.js';
import '../sheet.js';

/**
 * `reaction-picker`: any emoji as a reaction, opened by the "+" after the
 * message menu's quick six (chat-actions.ts `reactionBar`). Props: `mine`,
 * the emoji we already reacted with (marked; picking one takes it back, as a
 * quick one does), `allowed` when the room names the only reactions it
 * takes, and `pick`, which reacts. The picker (views/emoji-picker.ts) and
 * its emoji are loaded the first time this opens, not with the page: the
 * element upgrades in the sheet once its chunk is in.
 */
registerDialog('reaction-picker', { surfaces: ['modal'], width: '400px', height: '70%' }, (props, { store, close }) => {
    void import('../emoji-picker.js');
    const pick = props.pick as ((emoji: string) => void) | undefined;
    const mine = Array.isArray(props.mine) ? (props.mine as string[]) : [];
    const allowed = Array.isArray(props.allowed) ? (props.allowed as string[]) : undefined;
    return html`<aim-sheet data-sheet="reaction-picker" heading=${t('Add reaction')} style="--pad: 0">
        <aim-emoji-picker
            .store=${store}
            .mine=${mine}
            .allowed=${allowed}
            @pick=${(e: CustomEvent<{ emoji: string }>) => {
                close();
                rememberEmoji(store.settings, e.detail.emoji);
                pick?.(e.detail.emoji);
            }}
        ></aim-emoji-picker>
    </aim-sheet>`;
});
