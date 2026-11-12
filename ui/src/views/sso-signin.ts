import { buildConfig } from '../build-config.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { ssoLogin, type SsoAccount } from '../state/sso.js';
import { profileSetup } from '../state/profile-setup.js';
import { TauriTransport } from '../protocol/tauri-transport.js';

/*
 * What a broker sign-in ends in, for every build that has one (`sso` in
 * AUTH_SOURCES, `buildConfig.auth.sso`): the account the broker handed back is
 * added and signed in as any other, as `AppController` does with
 * `m_accounts.add`, and the profile screen follows (once per account).
 * Until 2026-09-25 this lived in the Estonian module; since 0.14 there is
 * one client and the screen is every broker sign-in's (docs/one-client.md).
 */
onStoreOpen((store) => {
    if (!buildConfig.auth.sso) return;
    wire(store);
    const sso = ssoLogin(store);
    void sso.refresh();
    // A browser tab back from the broker finishes here, once the store can
    // take the account; the desktop shell is called back on its own port.
    if (!TauriTransport.available()) void sso.resume();
});

/** Once per store: the sign-in's two consequences. */
function wire(store: Store): void {
    store.feature('sso-wiring', () => {
        const sso = ssoLogin(store);
        sso.onSignedIn((account) => signedIn(store, account));
        profileSetup(store).onOffered((acc) => store.ui.open('profile-setup', { acc }));
        return true;
    });
}

/**
 * The credential type is checked so a broker that moves to bearer tokens
 * before the session speaks them is refused here rather than stored as a
 * password. Then the profile screen, if this account has not answered it
 * before.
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
    frontOnceConnected(store, account.jid);
    void profileSetup(store).begin(account.jid, account.profile);
}

/**
 * The account a broker handed back comes to the front once it connected,
 * as one the sign-in card watched does (`app-shell.ts`, #22): the sheet
 * went when the browser opened, so nothing else watches this one. A
 * refused sign-in stops the watch and leaves the front where it was.
 */
function frontOnceConnected(store: Store, jid: string): void {
    const offConnected = store.onConnected((acc) => {
        if (acc !== jid) return;
        done();
        store.selectAccount(acc);
    });
    const offRefused = store.backend.on('conn', 'AuthError', (args) => {
        if (String(args.acc ?? '') === jid) done();
    });
    function done() {
        offConnected();
        offRefused();
    }
}
