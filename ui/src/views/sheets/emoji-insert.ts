import { html } from 'lit';
import { t } from '../../i18n/index.js';
import { rememberEmoji } from '../../state/emoji-recents.js';
import { registerDialog } from './registry.js';
import '../sheet.js';

/**
 * `emoji-insert`: an emoji for a text field that has no Media sheet of its
 * own (a thread's composer, a search, a form), from the field menu's Insert
 * Emoji (views/insert-emoji.ts). Props: `insert`, which puts the pick in the
 * field. The picker is the reaction picker's (views/emoji-picker.ts),
 * loaded the first time this opens.
 */
registerDialog('emoji-insert', { surfaces: ['modal'], width: '400px', height: '70%' }, (props, { store, close }) => {
    void import('../emoji-picker.js');
    const insert = props.insert as ((emoji: string) => void) | undefined;
    return html`<aim-sheet data-sheet="emoji-insert" heading=${t('Emoji')} style="--pad: 0">
        <aim-emoji-picker
            .store=${store}
            @pick=${(e: CustomEvent<{ emoji: string }>) => {
                close();
                rememberEmoji(store.settings, e.detail.emoji);
                insert?.(e.detail.emoji);
            }}
        ></aim-emoji-picker>
    </aim-sheet>`;
});
