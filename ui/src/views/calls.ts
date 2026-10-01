import { html } from 'lit';
import { t } from '../i18n/index.js';
import { registerSheet } from './sheets/registry.js';
import { shortcut } from './shortcuts.js';
import './call-view.js';
import './call-notice.js';
import './sheet.js';

/*
 * The calls feature: the call as a sheet (`CallWindow.qml` and
 * `IncomingCallDialog.qml` in the frame every other dialog has), and Esc
 * for a call sheet that has lost the focus. The strip a minimized call
 * collapses into, and the media that keeps playing under it, are the
 * dock's (`<aim-call-dock>`, mounted by the shell).
 */

registerSheet('call', (props, { store }) => {
    const sid = String(props.sid ?? '');
    const peer = store.state.calls[sid]?.peer ?? '';
    // Closing the sheet -- the header's chevron, Esc, the scrim -- leaves
    // the call running and puts it in the strip (see call-view.ts); only a
    // call that is over has nothing left to show, so it goes with its view.
    const closing = () => {
        const c = store.state.calls[sid];
        if (c && (c.state === 'ended' || c.state === 'failed')) store.callAction(sid, 'dismiss');
    };
    return html`<aim-sheet
        heading=${peer ? t('Call — {peer}', { peer }) : t('Call')}
        minimize
        style="--sheet-width:440px"
        @close=${closing}
    >
        <aim-call-view .store=${store} .sid=${sid}></aim-call-view>
    </aim-sheet>`;
});

/*
 * The sheet takes Esc itself when it has the focus. This is for when it
 * does not -- the focus fell to the body -- and minimizes the call sheet on
 * top, as its own Esc would. Never hangs up: no key ends a call.
 */
shortcut('Escape', (_e, store) => {
    const top = store.ui.state.sheets.at(-1);
    if (!top || top.kind !== 'call') return false;
    store.ui.close(top.id);
});
