import { html } from 'lit';
import { chatAcc } from '../protocol/model.js';
import { onStoreOpen } from '../state/store.js';
import { contactsFirst, gateText, presenceGate } from '../state/presence-gate.js';
import { privacyChoices } from '../state/privacy-choices.js';
import { registerComposerGate } from './composer-gates.js';
import { gatewayChats } from '../state/gateway-chat.js';
import { plainName } from '../state/stranger-name.js';
import { addContactNamed } from '../state/contact-name.js';
import './presence-gate.js';
import './profile-setup-sheet.js';

/*
 * The contacts-first gate in place of a stranger's composer (C18,
 * anotherim-desktop docs/discovery.md), and the profile screen after a broker
 * sign-in (D6): the Estonian edition's two pieces, now core
 * (docs/one-client.md). Whether the gate stands is the account's `contacts_first`
 * (state/privacy-choices.ts), off until chosen; the profile screen is offered by
 * `views/sso-signin.ts` after every broker sign-in, once per account.
 */

registerComposerGate(({ store, acc, chat, messages }) => {
    const gate = presenceGate(chat, messages, contactsFirst(store, chatAcc(chat, acc)), acc, !!gatewayChats(store).want(acc, chat.jid));
    if (gate === 'open') return null;
    return html`<aim-presence-gate
        .text=${gateText(gate, plainName(store, acc, chat))}
        ?canAsk=${gate !== 'waiting'}
        @request-presence=${() => void addContactNamed(store, { acc, jid: chat.jid, name: chat.name ?? '' })}
    ></aim-presence-gate>`;
});

onStoreOpen((store) => {
    privacyChoices(store).ensure();
});
