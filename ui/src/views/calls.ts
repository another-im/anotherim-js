import { html } from 'lit';
import { t } from '../i18n/index.js';
import { registerSheet } from './sheets/registry.js';
import { shortcut } from './shortcuts.js';
import { ringingCalls } from './incoming-call.js';
import './call-view.js';
import './call-notice.js';
import './sheet.js';

/*
 * The calls feature: the call view as a sheet (`CallWindow.qml`), and Esc for
 * a call that is ringing at us (`IncomingCallDialog.qml`'s Shortcut). The
 * dialog itself is mounted by the shell (`<aim-call-host>`), since it has to
 * sit over everything, sheets included.
 */

registerSheet('call', (props, { store }) => {
    const sid = String(props.sid ?? '');
    const peer = store.state.calls[sid]?.peer ?? '';
    // Closing the view leaves the call running (see call-view.ts); a call
    // that is over has nothing left to show, so it goes with its view.
    const closing = () => {
        const c = store.state.calls[sid];
        if (c && (c.state === 'ended' || c.state === 'failed')) store.callAction(sid, 'dismiss');
    };
    return html`<aim-sheet heading=${peer ? t('Call — {peer}', { peer }) : t('Call')} style="--sheet-width:440px" @close=${closing}>
        <aim-call-view .store=${store} .sid=${sid}></aim-call-view>
    </aim-sheet>`;
});

/*
 * The dialog takes Esc itself when it has the focus. This is for when it
 * does not -- the reader clicked back into the page -- and declines the
 * newest ringing call, the one drawn on top. Nothing ringing: not ours.
 */
shortcut('Escape', (_e, store) => {
    const top = ringingCalls(store.state).at(-1);
    if (!top) return false;
    store.callAction(top.sid, 'reject');
});
