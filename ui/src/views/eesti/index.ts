import { html } from 'lit';
import { edition } from '../../edition.js';
import { onStoreOpen } from '../../state/store.js';
import { chatActions } from '../../state/chat-actions.js';
import { CONTACTS_FIRST, contactsFirst, gateText, presenceGate } from '../../state/presence-gate.js';
import { registerComposerGate } from '../composer-gates.js';
import './presence-gate.js';
import './profile-setup-sheet.js';

/*
 * The Estonian edition (docs/eesti-edition.md): what another-im-qt hides
 * behind `App.estonian`, hidden here behind `edition.eesti`, which every
 * hook below asks when it runs. The plain product imports this module and
 * gets nothing from it: no gate, no setting read.
 *
 * - the profile screen after a state sign-in (`profile-setup-sheet.ts`,
 *   opened by the sign-in wiring in `views/sso-signin.ts`);
 * - the contacts-first gate in place of a stranger's composer (C18).
 *
 * The welcome screen and the state sign-in itself are no longer here: since
 * 2026-09-25 both products share `views/welcome.ts` and `signin-card.ts`,
 * with "Log in with RIA SSO" one of the buttons `AUTH_SOURCES` names, and
 * the sign-in's consequences live in `views/sso-signin.ts`. This module is
 * the `eesti` entry of `MODULES`; without it the RIA button is not offered
 * (`edition.auth.eesti`).
 */

registerComposerGate(({ store, acc, chat, messages }) => {
    if (!edition.eesti) return null;
    const gate = presenceGate(chat, messages, contactsFirst(store));
    if (gate === 'open') return null;
    return html`<aim-presence-gate
        .text=${gateText(gate, chat.name || chat.jid)}
        ?canAsk=${gate !== 'waiting'}
        @request-presence=${() => chatActions(store).addContact(acc, chat.jid, chat.name ?? '')}
    ></aim-presence-gate>`;
});

onStoreOpen((store) => {
    if (edition.eesti) void store.settings.read(CONTACTS_FIRST).catch(() => '');
});
