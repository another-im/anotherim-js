import { html } from 'lit';
import { edition } from '../../edition.js';
import { t } from '../../i18n/index.js';
import { onStoreOpen, type Store } from '../../state/store.js';
import { ssoLogin, type SsoAccount } from '../../state/sso.js';
import { profileSetup } from '../../state/profile-setup.js';
import { chatActions } from '../../state/chat-actions.js';
import { CONTACTS_FIRST, contactsFirst, gateText, presenceGate } from '../../state/presence-gate.js';
import { TauriTransport } from '../../protocol/tauri-transport.js';
import { registerShellLayer } from '../shell-layers.js';
import { registerComposerGate } from '../composer-gates.js';
import { welcomePhase } from './welcome.js';
import './welcome.js';
import './presence-gate.js';
import './profile-setup-sheet.js';

/*
 * The Estonian edition (docs/eesti-edition.md): what another-im-qt hides
 * behind `App.ssoAvailable`, hidden here behind `edition.eesti`, which every
 * hook below asks when it runs. The plain product imports this module and
 * gets nothing from it: no layer, no gate, no sign-in hook.
 *
 * - the welcome screen over the shell until there is an account;
 * - "Sign in with Estonian ID" as the one way in (on the welcome screen, and
 *   in the add-account sheet, which shows no Jabber ID form in this edition:
 *   `add-account.ts`), with a custom broker address folded under it;
 * - after a state sign-in, the account added and signed in as any other, and
 *   the profile screen offered (`AppController`'s `signedIn` hook and
 *   `AccountRail.qml`'s);
 * - the contacts-first gate in place of a stranger's composer (C18).
 */

registerShellLayer(({ store, state, openAddAccount }) => {
    if (!edition.eesti) return null;
    const phase = welcomePhase(state);
    if (phase === 'done') return null;
    return html`<aim-eesti-welcome .store=${store} .phase=${phase} .openAddAccount=${openAddAccount}></aim-eesti-welcome>`;
});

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

// The sign-in itself follows the build's ways in, not the product: a plain
// client built with AUTH_SSO=1 signs in through the broker from its own
// first-run screen (`views/welcome.ts`), and takes the account the same way.
onStoreOpen((store) => {
    if (!edition.auth.sso) return;
    wire(store);
    const sso = ssoLogin(store);
    void sso.refresh();
    if (edition.eesti) void store.settings.read(CONTACTS_FIRST).catch(() => '');
    // A browser tab back from the broker finishes here, once the store can
    // take the account; the desktop shell is called back on its own port.
    if (!TauriTransport.available()) void sso.resume();
});

/** Once per store: the sign-in's two consequences. */
function wire(store: Store): void {
    store.feature('eesti-wiring', () => {
        const sso = ssoLogin(store);
        const profile = profileSetup(store);
        sso.onSignedIn((account) => signedIn(store, account));
        profile.onOffered((acc) => store.ui.open('profile-setup', { acc }));
        return true;
    });
}

/**
 * The broker's account becomes an ordinary one: added and enabled, as
 * `AppController` does with `m_accounts.add`. The credential type is checked
 * so a broker that moves to bearer tokens before the session speaks them is
 * refused here rather than stored as a password. Then the profile screen,
 * if this account has not answered it before.
 */
function signedIn(store: Store, account: SsoAccount): void {
    const sso = ssoLogin(store);
    if (account.type !== 'password') {
        sso.refuse(t('The sign-in service returned a {type} credential, which this build cannot use yet.', { type: account.type }));
        return;
    }
    // A browser account has no TCP to dial, so it is given the WebSocket
    // this deployment names; the desktop connects to the domain as Qt does.
    store.signIn(account.jid, account.secret, TauriTransport.available() ? '' : sso.websocketUrl);
    void profileSetup(store).begin(account.jid, account.profile);
}
