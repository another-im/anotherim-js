import { html } from 'lit';
import { t } from '../i18n/index.js';
import { sameChat } from '../protocol/model.js';
import type { CallWindowMode } from '../state/call-window.js';
import { personNameOf } from '../state/person-name.js';
import { registerDialog } from './sheets/registry.js';
import './call-view.js';
import './group-call-view.js';
import './call-notice.js';
import './calls-sheet.js';
import './sheet.js';
import { callOver } from '../state/calls.js';

/*
 * The calls feature: the call as a sheet (`CallWindow.qml` and
 * `IncomingCallDialog.qml` in the frame every other dialog has); Esc for a
 * call sheet that has lost the focus minimizes it as for any sheet
 * (`state/shell.ts` `dismissTopLayer`). The strip a minimized call
 * collapses into, and the media that keeps playing under it, are the
 * dock's (`<aim-call-dock>`, mounted by the shell). The account's call log,
 * the account menu's Calls, is its own sheet (calls-sheet.ts).
 */

// Two surfaces (state/dialogs.ts): the sheet, and on the desktop a window
// of its own (state/call-window.ts), which the call's appearing picks
// rather than the policy, as the console's Pop out does. In the window the
// call screen has no sheet around it and carries the window's own buttons
// (`windowTools`, the window's mode), which say `window-tool`.
registerDialog('call', { surfaces: ['modal', 'window'], width: '820px', height: '640px' }, (props, { store, mode }) => {
    const sid = String(props.sid ?? '');
    if (mode === 'window') {
        return html`<aim-call-view .store=${store} .sid=${sid} .windowTools=${(props.windowTools as CallWindowMode | undefined) ?? null}></aim-call-view>`;
    }
    const call = store.state.calls[sid];
    // Named as the call screen names them (it is the dialog's accessible name too): personNameOf, the row's name, the address without one.
    const peer = call ? personNameOf(store, call.acc, call.peer) || store.state.chats.find((x) => sameChat(x, call.acc, call.peer))?.name || call.peer : '';
    // Closing the sheet -- the header's chevron, Esc, the scrim -- leaves
    // the call running and puts it in the strip (see call-view.ts); only a
    // call that is over has nothing left to show, so it goes with its view.
    const closing = () => {
        const c = store.state.calls[sid];
        if (c && callOver(c)) store.callAction(sid, 'dismiss');
    };
    // Bare: the call screen draws its own band (call-view.ts), and the
    // minimize button floats in the top corner; a window-sized card on the
    // desktop, the whole window on a phone.
    return html`<aim-sheet
        data-sheet="call"
        heading=${peer ? t('Call — {peer}', { peer }) : t('Call')}
        minimize
        bare
        style="--sheet-width:820px; --sheet-height:640px"
        @close=${closing}
    >
        <aim-call-view .store=${store} .sid=${sid}></aim-call-view>
    </aim-sheet>`;
});

// A group call we are in (state/group-call-grid.ts), Muji or SFU: its
// grid in the same bare sheet, minimized by the same corner button; the
// chat's call card brings it back. A sheet on every platform: the desktop's
// call window mirrors one-to-one calls only.
registerDialog('groupcall', { surfaces: ['modal'], width: '960px', height: '680px' }, (props, { store }) => {
    const key = String(props.key ?? '');
    return html`<aim-sheet data-sheet="groupcall" heading=${t('Group call')} minimize bare style="--sheet-width:960px; --sheet-height:680px">
        <aim-group-call-view .store=${store} .key=${key}></aim-group-call-view>
    </aim-sheet>`;
});
