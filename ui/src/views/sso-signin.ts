import { buildConfig } from '../build-config.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { site } from '../state/site.js';
import { ssoLogin, type SsoAccount } from '../state/sso.js';
import { routeFields } from '../state/route.js';
import { profileSetup } from '../state/profile-setup.js';
import { TauriTransport } from '../protocol/tauri-transport.js';

/*
 * What a broker sign-in ends in, for every build that has one (`sso` in
 * AUTH_SOURCES, `buildConfig.auth.sso`): the account the broker handed back is
 * added and signed in as any other, as `AppController` does with
 * `m_accounts.add`, and the profile screen follows (once per account), for
 * every broker sign-in (docs/one-client.md).
 */
onStoreOpen((store) => {
    if (!buildConfig.auth.sso) return;
    wire(store);
    const sso = ssoLogin(store);
    void sso.refresh();
    // A browser tab back from the broker finishes here, once the store can
    // take the account; the desktop shell is called back on its own port.
    // The deployment's address for its domain (state/site.ts) is waited for, a few seconds at most.
    if (!TauriTransport.available()) void site.settled.then(() => sso.resume());
});

/** Once per store: the sign-in's two consequences. */
function wire(store: Store): void {
    store.feature('sso-wiring', () => {
        const sso = ssoLogin(store);
        sso.onSignedIn((account) => signedIn(store, account));
        profileSetup(store).onOffered((acc) => store.ui.open('profile-setup', { acc }));
        if (!TauriTransport.available()) sayRefusal(store);
        return true;
    });
}

/**
 * A browser tab back from the broker with a refusal: with no account here
 * the welcome opens the organisation's card, which says it (welcome.ts);
 * with one there is no card, so it is a notice (issue #310).
 */
function sayRefusal(store: Store): void {
    const sso = ssoLogin(store);
    const say = () => {
        if (!sso.resumed || sso.stage !== 'error' || !store.state.accountsKnown) return;
        offSso();
        offStore();
        if (store.state.accounts.length) store.ui.toast(sso.error, 8000);
    };
    const offSso = sso.subscribe(say);
    const offStore = store.subscribe(say);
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
        sso.refuse(t('This version cannot use what the sign-in service returned ({type}).', { type: account.type }));
        return;
    }
    // A browser account has no TCP to dial, so it is given the WebSocket
    // this deployment names; the desktop connects to the domain as Qt does.
    store.signIn(account.jid, account.secret, TauriTransport.available() ? '' : sso.websocketUrl, routeFields(sso.route));
    frontOnceConnected(store, account.jid);
    void profileSetup(store).begin(account.jid, account.profile);
}

/**
 * The account a broker handed back comes to the front once it connected,
 * as one the sign-in card watched does (`app-shell.ts`): the sheet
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
