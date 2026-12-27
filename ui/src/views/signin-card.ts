import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { SignInServer } from '../state/store.js';
import { accountsState, stateText } from '../state/accounts.js';
import { ssoLogin, type SsoLogin } from '../state/sso.js';
import { Registration } from '../state/registration.js';
import { accountInvites, type KeptInvite } from '../state/account-invite.js';
import { fieldVar, type DataForm, type FormField } from '../protocol/model.js';
import { normJid, sameJid } from '../protocol/jid.js';
import { oauthSignIn, type OAuthSignIn } from '../state/oauth-signin.js';
import { addressTarget, signInMethods, type SignInMethod } from '../state/signin-methods.js';
import type { AimDataForm } from './data-form.js';
import { validServer } from '../state/signin-methods.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { buildConfig, modules, type AuthSource } from '../build-config.js';
import { site } from '../state/site.js';
import logo from './anotherim-logo.svg';
import './data-form.js';
import './signin-qr.js';
import './signin-restore.js';
import './signin-conversations.js';
import { conversationsImport } from '../state/conversations-import.js';
import { certificates, type UntrustedCertificate } from '../state/certificates.js';
import { leadText, reasonText } from './certificate-prompt.js';
import './route-chooser.js';
import type { RouteChangeDetail } from './route-chooser.js';
import { DIRECT, NO_ADDRESS, routeFields, routeKind, routeProblem, routesByBrowser, webSocketOnly, type Route } from '../state/route.js';
import { confirmOlderSignIn } from '../state/sign-in-protocol.js';

/**
 * The card's screens: the menu (the provider, the address and the ways in),
 * and one process screen per way in. `provider` is the provider and the
 * connection set by hand.
 */
export type SignInStage = 'menu' | 'oauth' | 'qr' | 'restore' | 'conversations' | 'provider' | 'sso' | 'register';

/** A broker URL as the chooser names it: its host, the scheme and path dropped. */
export function brokerLabel(url: string): string {
    try {
        return new URL(url).host || url;
    } catch {
        return url;
    }
}

/**
 * The `var` of the Repeat password field the sign-up adds to the server's
 * form. The card's own: it is compared here and never sent.
 */
export const REPEAT_VAR = 'password-repeat';

/** A username and a server make a bare JID, normalised (`normJid`); a username that is already one is kept. */
export function jidOf(username: string, server: string): string {
    const user = username.trim();
    if (user.includes('@')) return normJid(user);
    return normJid(`${user}@${server.trim()}`);
}

export { validJid, validServer } from '../state/signin-methods.js';

/** A refused certificate as the sign-in's banner says it: what failed, why, and the fingerprint to compare. */
export function certificateError(c: UntrustedCertificate): string {
    return `${leadText(c)} ${reasonText(c.reason)} ${t('SHA-256')}: ${c.sha256}`;
}

/**
 * The one sign-in flow (docs/building.md, the build knobs; by QR code, by
 * SSO or by password, as the server allows): the menu leads with the provider and
 * *Change*, then the address and *Continue on <provider>* (OAuth,
 * `state/oauth-signin.ts`). A provider that has no sign-in page of its own,
 * or a page with no way back from one, gets the password field in its place
 * (`Store.signIn`, watched here until `connected`, or undone on
 * `auth-error`/`conn-error` so the same form corrects it). Then the other
 * ways in (`state/signin-methods.ts`), each a screen of the card with a Back
 * arrow: the QR code and the restore (a fresh install's), the organisation's
 * broker (`state/sso.ts`), the provider with the connection by hand, and
 * *Create an account* (XEP-0077, `state/registration.ts`), which asks the
 * provider at once, with the invitation kept for it (XEP-0445,
 * `state/account-invite.ts`) or one pasted there.
 *
 * `intro`: the welcome screen's card, opened on Sign in, Create an account
 * or the restore; Back on the screen it was opened on is the welcome's.
 *
 * Events, bubbling and composed: `stage-change {stage}`, `sign-in-pending
 * {acc}`, `signed-in {acc, signedUp?}`, `sign-in-failed {acc, error}`, `back`
 * (the sheet's menu), `sso-started`, and the QR and restore screens'
 * `qr-login`, `invite`, `restore-backup`. The card owns no accounts.
 */
@customElement('aim-signin-card')
export class AimSignInCard extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: block;
            }

            /* The column only: the frame is the host's (welcome.ts's card, the
               add-account sheet), and formStyles' .card would draw a second
               box inside it. */
            .card {
                display: grid;
                gap: 12px;
                width: 100%;
                margin: 0;
                padding: 0;
                border: 0;
                background: none;
            }

            /* Back over a large title, left: a phone's screen head. */
            .head {
                display: grid;
                justify-items: start;
                gap: 6px;
                margin-bottom: 6px;
            }

            .head h2 {
                margin: 0;
                font-size: 26px;
                font-weight: 700;
                line-height: 1.2;
            }

            .back {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 40px;
                height: 40px;
                margin-left: -8px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: transparent;
                color: var(--text-primary);
                cursor: pointer;
            }

            .back:hover {
                background: var(--menu-hover);
            }

            .hint {
                margin: -4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .way {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: 100%;
                min-height: 50px;
                padding: 10px 14px;
                border-radius: var(--radius-control);
                font-size: 15px;
                font-weight: 700;
            }

            .way.secondary {
                border: 0;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .way.secondary:hover {
                background: color-mix(in srgb, var(--accent) 22%, transparent);
            }

            .or {
                margin: 0;
                color: var(--text-dim);
                text-align: center;
                font-size: var(--font-size-small);
            }

            .banner {
                margin: 0;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--negative);
                background: color-mix(in srgb, var(--negative) 12%, transparent);
                color: var(--negative);
                font-size: var(--font-size-small);
                text-align: center;
                /* A certificate's fingerprint is one word without a place to break. */
                overflow-wrap: anywhere;
            }

            .status {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            label.top {
                display: block;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .field {
                margin: 0;
            }

            input,
            select {
                width: 100%;
                min-height: 48px;
                padding: 10px 14px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            /* Room for the chevron shared-styles.ts draws. */
            select {
                padding-right: 30px;
            }

            input[aria-invalid='true'] {
                border-color: var(--negative);
            }

            /* The username with the server as a suffix inside the box. */
            .with-suffix {
                display: flex;
                align-items: center;
                padding-right: 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .with-suffix input {
                flex: 1;
                min-width: 0;
                border: 0;
                background: transparent;
            }

            .with-suffix .suffix {
                /* A long server's name leaves the field its room. */
                max-width: 55%;
                overflow: hidden;
                text-overflow: ellipsis;
                color: var(--text-dim);
                white-space: nowrap;
            }

            .disclosure {
                margin: 0;
                padding: 0;
                border: 0;
                background: none;
                color: var(--accent);
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
                text-align: center;
            }

            .row {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
            }

            .go {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: 100%;
                min-height: 50px;
                border-radius: var(--radius-control);
                font-size: 16px;
                font-weight: 700;
            }

            .link-row {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
            }

            .quiet {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .quiet b {
                color: var(--accent);
                cursor: pointer;
            }

            .oauth-form {
                display: grid;
                gap: 10px;
            }

            .provider {
                display: flex;
                flex-direction: column;
                gap: 10px;
            }

            .provider .grow {
                flex: 1;
                min-height: 8px;
            }

            .oauth-hint {
                margin: 0;
            }

            /* The provider: its mark, its name over "Provider", and Change. */
            .provider-row,
            .choice {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 10px 14px;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            .mark {
                flex: none;
                display: grid;
                place-items: center;
                width: 34px;
                height: 34px;
                border-radius: 26%;
                background: var(--field);
                color: var(--text-dim);
                font-weight: 700;
            }

            .mark.ours {
                background: linear-gradient(160deg, var(--accent2), var(--accent-deep));
            }

            .mark img {
                width: 74%;
            }

            .pname {
                flex: 1;
                min-width: 0;
                display: grid;
            }

            .pname b {
                overflow-wrap: anywhere;
            }

            .pname small {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .change-provider {
                font-weight: 700;
            }

            .choices {
                display: grid;
                gap: 8px;
            }

            .choice {
                cursor: pointer;
            }

            .choice input[type='text'] {
                flex: 1;
                min-width: 0;
                min-height: 28px;
                padding: 2px 0;
                border: 0;
                background: transparent;
            }

            .choice input[type='radio'] {
                flex: none;
                width: 22px;
                height: 22px;
                min-height: 0;
                margin: 0;
                padding: 0;
                accent-color: var(--accent);
            }

            /* Advanced settings: the connection by hand, folded away until asked for. */
            .advanced {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                align-self: flex-start;
                margin-top: 6px;
                font-weight: 700;
            }

            .advanced .icon {
                transition: transform 0.15s;
            }

            .advanced[aria-expanded='true'] .icon {
                transform: rotate(180deg);
            }

            .advanced-fields {
                display: grid;
                gap: 10px;
            }

            .advanced-fields > .hint:first-child {
                margin: 0;
                text-align: start;
            }

            .host-port {
                grid-template-columns: 2fr 1fr;
            }

            /* The sign-in protocol's switch, under the connection by hand. */
            .sasl2-row {
                display: flex;
                align-items: center;
                gap: 10px;
                cursor: pointer;
            }

            .sasl2-row input {
                flex: none;
                width: 20px;
                height: 20px;
                min-height: 0;
                margin: 0;
                padding: 0;
                accent-color: var(--accent);
            }

            .sasl2-row + .hint {
                margin: -6px 0 0;
                text-align: start;
            }

            .use-password {
                justify-self: center;
                padding: 6px 10px;
                font-weight: 700;
            }

            .notice-line {
                margin: 0;
            }

            .or {
                display: flex;
                align-items: center;
                gap: 10px;
            }

            .or::before,
            .or::after {
                content: '';
                flex: 1;
                border-top: var(--hairline-width) solid var(--hairline);
            }

            .way .icon {
                flex: none;
            }

            .who {
                margin: 0;
                text-align: center;
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .notice {
                margin: 0;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--background2);
                font-size: var(--font-size-small);
                line-height: 1.4;
                text-align: center;
            }

            .pow-note {
                text-align: start;
                line-height: 1.4;
            }
        `,
    ];

    /** The store, for the sign-in, the broker and the sign-up; a card without one only draws. */
    @property({ attribute: false }) store: Store | null = null;
    /** The buttons of the menu, in order; the build's unless the host narrows them. */
    @property({ attribute: false }) sources: readonly AuthSource[] = buildConfig.sources;
    /** The screen up; the host may open the card on a process screen (`add-account` on Create an account). */
    @property({ type: String }) stage: SignInStage = 'menu';
    /** In a sheet: the menu gets a Back arrow of its own that fires `back`, and the title says "Add an account". */
    @property({ type: Boolean }) closable = false;
    /** The welcome screen's: Back on the screen it opened with says `back`, and the restore and the sign-up are the welcome's buttons. */
    @property({ type: Boolean }) intro = false;
    /**
     * A server to start on, from a link (`xmpp:host?register`): chosen in
     * the server chooser when it arrives, which the user may still change.
     */
    @property({ type: String }) presetServer = '';
    /** The restore screen's refusal, in the backend's words; the owner's (the welcome screen's). */
    @property({ type: String }) restoreError = '';
    /** True while a restore runs. */
    @property({ type: Boolean }) restoreBusy = false;

    /** The menu's address field: an address, a name at the provider, or a server. */
    @state() private address = '';
    @state() private addressProblem = '';
    @state() private server = site.server;
    @state() private otherServer = false;
    @state() private serverText = '';
    @state() private password = '';
    @state() private serverHost = '';
    @state() private serverPort = '';
    @state() private directTls = false;
    @state() private websocketUrl = '';
    /** The provider screen's host, port, TLS mode and WebSocket URL are shown. */
    @state() private advanced = false;
    /** The route the provider screen chose (state/route.ts); until then the one the accounts here go by. */
    @state() private route: Route = DIRECT;
    /** The provider screen was submitted over a route that cannot be used: said under its field. */
    @state() private routeTold = false;
    /** The QR code screen's route settings are shown. */
    @state() private qrRoute = false;
    /** The route is the person's choice, or their accounts' as read: not before does the card connect by itself. */
    #routeKnown = false;
    /** The sign-in protocol (state/sign-in-protocol.ts): SASL2 until turned off under Advanced settings. */
    @state() private sasl2 = true;
    /** "Another broker…" once touched; until then it follows the stored setting. */
    @state() private otherBroker: boolean | null = null;
    @state() private brokerText: string | null = null;
    /** The account whose sign-in is being watched, '' when none. */
    @state() private pending = '';
    /** The password field instead of Continue: asked for, or the provider has no sign-in page. */
    @state() private passwordMode = false;
    /** Why the password field came up in place of Continue. */
    @state() private notice = '';
    @state() private error = '';
    @state() private formProblem = '';
    /** "I have an invitation" was pressed: its field is up. */
    @state() private inviteField = false;
    /** The server's form has every required field answered (`<aim-data-form>.complete`). */
    @state() private formComplete = false;
    @state() private rev = 0;

    /** The server was chosen here or came with a link: the deployment's list no longer changes it. */
    #serverPicked = false;
    #offSite: (() => void) | undefined;
    #offAccounts: (() => void) | undefined;
    #offInvites: (() => void) | undefined;
    #offCerts: (() => void) | undefined;
    #offCeb: (() => void) | undefined;
    #offSso: (() => void) | undefined;
    #offOAuth: (() => void) | undefined;
    #offOAuthDone: (() => void) | undefined;
    #reg: Registration | null = null;
    #offReg: (() => void) | undefined;
    #signedUp = false;
    /** Providers that answered that they have no sign-in page of their own. */
    #noPage = new Set<string>();
    /** The screen the provider's goes back to. */
    #returnTo: SignInStage = 'menu';
    /** The screen the host opened the card on. */
    #entry: SignInStage | null = null;
    /** The provider the sign-up last asked by itself. */
    #asked = '';
    /**
     * The server's form as drawn: with Repeat password in it, built once per
     * form object, since a new one reseeds the data form's answers.
     */
    #drawn: { of: DataForm; form: DataForm } | null = null;
    /** The repeated password as last typed, to go back into a refreshed form beside the password tacky keeps. */
    #repeatTyped = '';
    /** The account being watched is one this card's sign-up just made. */
    #watchingSignUp = false;
    /**
     * The watched account's state when its sign-in went out: a refusal from
     * an earlier attempt still standing there is not this attempt's answer,
     * so #watch waits for the state to move first.
     */
    #staleState: string | null = null;
    /** The watched sign-in refused the server's certificate and waits on the user's answer to it. */
    #certHeld = false;

    /** The server the chooser names: the default, or the one typed. */
    get chosenServer(): string {
        return this.otherServer ? this.serverText.trim().toLowerCase() : this.server;
    }

    /** The route sign-in and sign-up go by: none in a browser tab, whose page dials for itself. */
    get chosenRoute(): Route {
        return routesByBrowser() ? DIRECT : this.route;
    }

    /** Whether the route chosen cannot be used yet, or the other accounts' is not read, said on the card then: nothing goes out by another. */
    #routeRefused(): boolean {
        const problem = routeProblem(this.chosenRoute, this.#routeKnown ? undefined : 'choose');
        if (problem) this.error = problem;
        return !!problem;
    }

    /** Start on the route the accounts here go by (AccountsState.usualRoute), once they are read. */
    #takeRoute() {
        if (this.#routeKnown) return;
        const usual = !this.store || routesByBrowser() ? DIRECT : accountsState(this.store).usualRoute();
        if (!usual) return;
        this.route = usual;
        this.#routeKnown = true;
    }

    /** The account a sign-in is being watched for, for the host. */
    get pendingAccount(): string {
        return this.pending;
    }

    override willUpdate(changed: Map<PropertyKey, unknown>) {
        this.#entry ??= this.stage;
        // A provider with no sign-in page of its own: back to the menu, with the password field.
        const o = this.#oauth;
        if (this.stage === 'oauth' && o?.stage === 'unsupported' && !this.pending) {
            this.#toPassword(o, o.account.slice(o.account.indexOf('@') + 1));
        }
        // The sign-in window closed before the server sent it back: the menu again.
        if (this.stage === 'oauth' && o?.stage === 'idle' && !this.pending) this.open('menu');
        if (changed.has('presetServer') && this.presetServer) this.#chooseServer(this.presetServer.trim().toLowerCase());
        if (this.store && !this.#offInvites) {
            const invites = accountInvites(this.store);
            this.#offInvites = invites.subscribe(() => this.rev++);
            // Opened on the sign-up: the invitation waiting for it says where.
            const kept = this.stage === 'register' && !this.presetServer ? invites.current : null;
            if (kept?.token) this.#chooseServer(kept.host);
            this.#takeWay(invites.for(this.chosenServer));
        }
        this.#takeRoute();
        this.#offSite ??= site.subscribe(() => this.#siteKnown());
        if (this.store && !this.#offAccounts) this.#offAccounts = accountsState(this.store).subscribe(() => this.#watch());
        // An answer to the certificate prompt moves a sign-in that waits on it.
        if (this.store && !this.#offCerts) {
            const certs = certificates(this.store);
            // Its question comes in front of this screen, not under it.
            const offs = [certs.attend(() => this.pending), certs.subscribe(() => this.#watch())];
            this.#offCerts = () => offs.forEach((off) => off());
        }
        // The Conversations import's way in waits for the backend to say it has it.
        if (this.store && !this.#offCeb) this.#offCeb = conversationsImport(this.store).subscribe(() => this.rev++);
        if (this.store && !this.#offSso && buildConfig.auth.sso) this.#offSso = ssoLogin(this.store).subscribe(() => this.rev++);
        if (this.store && !this.#offOAuth && buildConfig.auth.password) {
            const o = oauthSignIn(this.store);
            this.#offOAuth = o.subscribe(() => this.rev++);
            // The account is libtacky's now (added and enabled by oauth_finish):
            // watched like any sign-in, so the screen shows its connection.
            const signedIn = (jid: string) => {
                if (this.stage !== 'oauth') return;
                this.pending = jid;
                this.#emit('sign-in-pending', { acc: jid });
                this.#watch();
            };
            this.#offOAuthDone = o.onSignedIn(signedIn);
            // Back from the provider's page on this load (OAuthSignIn.resume),
            // finished before this card was up.
            if (o.resumed && o.stage === 'done' && o.account && !this.pending) signedIn(o.account);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offSite?.();
        this.#offSite = undefined;
        this.#offAccounts?.();
        this.#offAccounts = undefined;
        this.#offInvites?.();
        this.#offInvites = undefined;
        this.#offCerts?.();
        this.#offCerts = undefined;
        this.#offCeb?.();
        this.#offCeb = undefined;
        this.#offSso?.();
        this.#offSso = undefined;
        this.#offOAuth?.();
        this.#offOAuth = undefined;
        this.#offOAuthDone?.();
        this.#offOAuthDone = undefined;
        this.#dropRegistration();
    }

    #toPassword(o: OAuthSignIn, domain: string): void {
        this.#noPage.add(domain);
        o.cancel();
        this.open('menu');
        this.notice = t('{server} has no sign-in page of its own. Sign in with your password.', { server: domain });
    }

    /** The deployment's list came with the card up: its first server is the one offered, unless one was chosen or is in use. */
    #siteKnown() {
        this.rev++;
        const reg = this.#reg?.state;
        if (this.#serverPicked || this.pending || reg === 'submitting' || reg === 'registered') {
            // Chosen by its row, which the list has not: kept, as a server typed.
            if (!this.otherServer && !site.servers.includes(this.server)) {
                this.serverText = this.server;
                this.otherServer = true;
            }
            return;
        }
        if (this.otherServer || this.server === site.server) return;
        this.server = site.server;
        // The other server's form goes; the sign-up asks this one (`updated`).
        this.#dropRegistration();
    }

    /**
     * A step back from the host (Esc, the Android back gesture): a way in's
     * screen goes back to the menu, as its Back arrow does. False on the
     * menu, or while a sign-in is under way -- the host closes then. A
     * Conversations import under way takes the step and does nothing with
     * it: false would have the host close the sheet (or the welcome drop
     * the card) over an import that goes on, its end and its error unseen.
     */
    back(): boolean {
        if (this.#importing) return true;
        if (this.stage === 'menu' || this.pending || this.#atEntry) return false;
        this.#back();
        return true;
    }

    /** On the welcome's card, the screen it was opened on: its Back is the welcome's. */
    get #atEntry(): boolean {
        return this.intro && this.stage === this.#entry;
    }

    #chooseServer(host: string) {
        // A WebSocket address typed for another server is not this one's.
        if (host !== this.chosenServer) this.websocketUrl = '';
        this.#serverPicked = true;
        this.otherServer = !site.servers.includes(host);
        if (this.otherServer) this.serverText = host;
        else this.server = host;
    }

    /**
     * The sign-up goes on after a reload the way it went. Which way is all
     * that was kept of it: an address left out is asked for, never made up
     * for by a direct connection.
     */
    #takeWay(kept: KeptInvite | null) {
        if (!kept || routesByBrowser() || routeKind(this.route) !== 'direct') return;
        if (kept.way === 'tor' || kept.way === 'i2p') this.route = { proxy: '', tor: kept.way === 'tor', i2p: kept.way === 'i2p' };
        else if (kept.way === 'proxy') this.route = { proxy: NO_ADDRESS, tor: false, i2p: false };
        else return;
        this.#routeKnown = true;
    }

    /** An invitation pasted or scanned here: its server's form, asked for with it. */
    #onInvite = (e: CustomEvent<{ uri: string; token?: string }>) => {
        e.stopPropagation();
        if (!this.store) return;
        const { uri, token } = e.detail;
        const kept = accountInvites(this.store).take(uri || `xmpp:${this.chosenServer || site.server}?register;preauth=${token}`);
        if (kept) this.useInvite(kept);
    };

    /** The sign-up on the invitation's server; the host's too, for a link followed while the card is up. */
    useInvite(kept: KeptInvite): void {
        this.#chooseServer(kept.host);
        this.inviteField = false;
        this.formProblem = '';
        if (this.stage === 'register') this.#ask();
        else this.open('register');
    }

    /** Open a screen; the host hears of it. */
    open(stage: SignInStage): void {
        if (this.stage === stage) return;
        if (stage !== 'register') this.#dropRegistration();
        this.stage = stage;
        // The invitation kept says where, unless a server was chosen here.
        const kept = stage === 'register' && this.store && !this.otherServer ? accountInvites(this.store).current : null;
        if (kept?.token) this.#chooseServer(kept.host);
        // The connection set by hand opens with its fields shown, else folded away.
        if (stage === 'provider') this.advanced = !!(this.serverHost.trim() || this.serverPort.trim() || this.directTls || this.websocketUrl.trim() || !this.sasl2);
        this.error = '';
        this.formProblem = '';
        this.notice = '';
        this.dispatchEvent(new CustomEvent('stage-change', { detail: { stage }, bubbles: true, composed: true }));
    }

    override render() {
        switch (this.stage) {
            case 'oauth':
                return this.#screen(t('Sign in'), this.#oauthScreen());
            case 'qr':
                return this.#screen(
                    t('Sign in with a QR code'),
                    html`<aim-signin-qr
                            @account-invite=${this.#onInvite}
                            @qr-login=${(e: CustomEvent<{ route?: Route }>) => {
                                if (this.#routeRefused()) return e.stopPropagation();
                                this.error = '';
                                if (routeKind(this.chosenRoute) !== 'direct') e.detail.route = this.chosenRoute;
                            }}
                        ></aim-signin-qr>
                        ${routesByBrowser() ? nothing : this.#qrRoute()}`,
                );
            case 'restore':
                return this.#screen(
                    t('Restore a backup'),
                    html`<aim-signin-restore .error=${this.restoreError} ?busy=${this.restoreBusy}></aim-signin-restore>`,
                );
            case 'conversations':
                return this.#screen(
                    t('Import from Conversations'),
                    html`<aim-signin-conversations
                        .store=${this.store}
                        @conversations-imported=${(e: CustomEvent<{ acc: string }>) => {
                            // The account is in, history and all: done here
                            // whether or not it has connected yet (a sign-in's
                            // watch would remove an account that cannot).
                            e.stopPropagation();
                            // One new here has no address; the deployment may give it (state/site.ts).
                            const ws = this.store && conversationsImport(this.store).result?.created ? site.websocketFor(e.detail.acc) : '';
                            if (ws) this.store!.api.accountSet(e.detail.acc, { websocket_url: ws });
                            this.#emit('signed-in', { acc: e.detail.acc });
                        }}
                    ></aim-signin-conversations>`,
                );
            case 'provider':
                return this.#screen(t('Provider'), this.#providerScreen());
            case 'sso':
                return this.#screen(t('Sign in through your organisation'), this.#ssoScreen());
            case 'register':
                return this.#screen(t('Create an account'), this.#register());
            default:
                return this.#menu();
        }
    }

    // ---- the menu ---------------------------------------------------------

    /** The ways in this card draws on its menu (`state/signin-methods.ts`). */
    get methods(): SignInMethod[] {
        const has = (src: AuthSource) => this.sources.includes(src);
        const sso = this.#sso;
        return signInMethods({
            password: has('xmpp') && buildConfig.auth.password,
            modern: has('xmpp') && buildConfig.auth.modern,
            sso: has('sso') && buildConfig.auth.sso,
            brokerConfigured: sso?.configured ?? buildConfig.brokerNamed,
            backup: modules.backup,
            conversations: !!this.store && conversationsImport(this.store).supported,
            closable: this.closable,
        });
    }

    #menu() {
        const ways = this.methods;
        const has = (m: SignInMethod) => ways.includes(m);
        // The restore and the sign-up are the welcome's own buttons; the password is the form's.
        const others = ways.filter((m) => m === 'qr' || m === 'sso' || m === 'conversations' || (m === 'restore' && !this.intro));
        const provider = this.chosenServer || site.server;
        const busy = !!this.pending;
        const target = addressTarget(this.address, provider);
        // The server the address names, which may not be the provider's.
        const withPassword = this.#withPassword(target.kind === 'none' ? provider : target.domain);
        return html`<div class="card menu" role="group" aria-label=${t('Ways in')}>
            ${this.#head(this.closable ? t('Add an account') : t('Sign in'), this.closable || this.intro)}
            ${this.error ? html`<p class="banner" role="alert">${this.error}</p>` : nothing}
            ${has('oauth')
                ? html`${this.#providerRow()}
                      <form class="oauth-form" @submit=${withPassword ? this.#onPassword : this.#onOAuth}>
                          <label class="sr-only" for="address">${t('Your address')}</label>
                          <span class="with-suffix">
                              <input
                                  id="address"
                                  type="text"
                                  inputmode="email"
                                  autocomplete="username"
                                  autocapitalize="off"
                                  spellcheck="false"
                                  placeholder=${t('Username')}
                                  ?disabled=${busy}
                                  aria-invalid=${this.addressProblem ? 'true' : 'false'}
                                  .value=${this.address}
                                  @input=${(e: Event) => {
                                      this.address = (e.target as HTMLInputElement).value;
                                      this.addressProblem = '';
                                      this.error = '';
                                  }}
                              />
                              ${this.address.includes('@') ? nothing : html`<span class="suffix">@${provider}</span>`}
                          </span>
                          ${withPassword
                              ? html`<label class="sr-only" for="pw">${t('Password')}</label>
                                    <input
                                        id="pw"
                                        type="password"
                                        autocomplete="current-password"
                                        placeholder=${t('Password')}
                                        ?disabled=${busy}
                                        .value=${this.password}
                                        @input=${(e: Event) => {
                                            this.password = (e.target as HTMLInputElement).value;
                                            this.error = '';
                                        }}
                                    />`
                              : nothing}
                          ${this.addressProblem ? html`<p class="banner" role="alert">${this.addressProblem}</p>` : nothing}
                          ${this.notice ? html`<p class="hint notice-line">${this.notice}</p>` : nothing}
                          ${withPassword
                              ? html`<button type="submit" class="btn go login" ?disabled=${busy || target.kind !== 'account' || !this.password}>
                                        ${busy ? this.#connecting() : t('Sign in')}
                                    </button>`
                              : html`<button type="submit" class="btn go oauth-go" ?disabled=${!this.address.trim()}>
                                        ${t('Continue on {server}', { server: provider })} ${icon('openInNew', 16)}
                                    </button>
                                    <p class="hint oauth-hint">${t('You type your password on your provider’s own page, not here.')}</p>
                                    <button type="button" class="disclosure use-password" @click=${() => (this.passwordMode = true)}>
                                        ${t('Use address and password')}
                                    </button>`}
                      </form>`
                : nothing}
            ${has('oauth') && others.length ? html`<p class="or"><span>${t('or')}</span></p>` : nothing}
            ${others.map((m) => this.#wayButton(m, !has('oauth')))}
            ${has('register') && !this.intro
                ? html`<p class="quiet">
                      ${t("Don't have a chat account?")}
                      <b class="register" role="button" tabindex="0" @click=${() => this.open('register')}
                          @keydown=${(e: KeyboardEvent) => {
                              if (e.key === 'Enter' || e.key === ' ') this.open('register');
                          }}>${t('Create an account')}</b>
                  </p>`
                : nothing}
            ${ways.every((m) => m === 'restore' || m === 'conversations') ? html`<p class="hint">${t('Accounts cannot be added here in this version.')}</p>` : nothing}
        </div>`;
    }

    /** The password instead of Continue: asked for, a server with no page of its own, or no way back from one here. */
    #withPassword(server: string): boolean {
        return this.passwordMode || this.#noPage.has(server) || !this.#oauth?.available;
    }

    /** One of the ways in beside the address, as a button; the first is filled when there is no address field. */
    #wayButton(m: SignInMethod, lead: boolean) {
        const cls = `btn way ${lead ? '' : 'secondary'}`;
        switch (m) {
            case 'qr':
                return html`<button type="button" class="${cls} qr" @click=${() => this.open('qr')}>
                    ${icon('qrScan', 18)} ${t('Sign in with a QR code')}
                </button>`;
            case 'restore':
                return html`<button type="button" class="${cls} restore" @click=${() => this.open('restore')}>
                    ${icon('hardDrive', 18)} ${t('Restore a backup')}
                </button>`;
            case 'conversations':
                return html`<button type="button" class="${cls} conversations" @click=${() => this.open('conversations')}>
                    ${icon('download', 18)} ${t('Import from Conversations…')}
                </button>`;
            case 'sso':
                return html`<button type="button" class="${cls} sso" @click=${() => this.open('sso')}>
                    ${icon('group', 18)} ${t('Sign in through your organisation')}
                </button>`;
            default:
                return nothing;
        }
    }

    /** The provider, its mark and Change: the menu's and the sign-up's first row. */
    #providerRow() {
        const p = this.chosenServer || site.server;
        return html`<div class="provider-row">
            ${this.#mark(p)}
            <span class="pname"><b class="provider-name">${p}</b><small class="pvia">${this.#via() || t('Provider')}</small></span>
            <button type="button" class="disclosure change-provider" ?disabled=${!!this.pending} @click=${() => this.#openProvider()}>
                ${t('Change')}
            </button>
        </div>`;
    }

    /** The route the card connects by, where it is not directly. */
    #via(): string {
        const kind = routeKind(this.chosenRoute);
        return kind === 'tor' ? t('Through Tor') : kind === 'i2p' ? t('Through I2P') : kind === 'proxy' ? t('Through a SOCKS5 proxy') : '';
    }

    /** Our logo for another.im, the first letter for any other. */
    #mark(server: string) {
        return server === 'another.im'
            ? html`<span class="mark ours" aria-hidden="true"><img src=${logo} alt="" /></span>`
            : html`<span class="mark" aria-hidden="true">${(server[0] ?? '?').toUpperCase()}</span>`;
    }

    #openProvider() {
        this.#returnTo = this.stage;
        this.open('provider');
    }

    // ---- Sign in (OAuth) ----------------------------------------------------

    get #oauth(): OAuthSignIn | null {
        return this.store && buildConfig.auth.password ? oauthSignIn(this.store) : null;
    }

    #onOAuth = (e: Event) => {
        e.preventDefault();
        const o = this.#oauth;
        if (!o) return;
        const provider = this.chosenServer || site.server;
        const target = addressTarget(this.address, provider);
        if (target.kind !== 'account') {
            this.addressProblem = t('That is not an address. It looks like name@{server}.', { server: provider });
            return;
        }
        this.addressProblem = '';
        if (this.#routeRefused()) return;
        // No way back from the server's page here: the password.
        if (!o.available) {
            this.passwordMode = true;
            return;
        }
        this.open('oauth');
        // The route and the address the card would give `account add`: the sign-in and the account it makes go by them.
        void o.start(target.jid, this.chosenRoute, this.websocketUrl.trim() || site.websocketFor(target.jid));
    };

    #oauthScreen() {
        const o = this.#oauth;
        if (!o) return html`<p class="hint">${t('Signing in is not available here.')}</p>`;
        const acc = o.account;
        const server = acc.slice(acc.indexOf('@') + 1);
        if (this.pending) {
            return html`<div class="card oauth">
                <p class="who">${acc}</p>
                <p class="status" role="status">${this.#connecting()}</p>
            </div>`;
        }
        const again = html`<button type="button" class="disclosure again" @click=${() => o.reopen()}>
            ${t('Open the sign-in page again')}
        </button>`;
        const toPassword = html`<button
            type="button"
            class="btn way secondary to-password"
            @click=${() => {
                this.passwordMode = true;
                this.#back();
            }}
        >
            ${t('Sign in with a password')}
        </button>`;
        let body: TemplateResult;
        switch (o.stage) {
            case 'asking':
                body = html`<p class="status" role="status">${t('Asking {server} how to sign in…', { server })}</p>
                    <button type="button" class="btn btn--quiet oauth-cancel" @click=${() => this.#back()}>${t('Cancel')}</button>`;
                break;
            case 'browser':
                body = html`<p class="status" role="status">
                        ${t('Finish signing in on your provider’s page in the browser, then come back here.')}
                    </p>
                    <div class="link-row">
                        ${again}
                        <button type="button" class="btn btn--quiet oauth-cancel" @click=${() => this.#back()}>${t('Cancel')}</button>
                    </div>`;
                break;
            case 'finishing':
            case 'done':
                body = html`<p class="status" role="status">${t('Signing in…')}</p>`;
                break;
            case 'unsupported':
                body = html`<p class="notice unsupported">
                        ${t('{server} does not offer signing in on its own page. Sign in with your password instead.', { server })}
                    </p>
                    ${o.error ? html`<p class="hint why">${o.error}</p>` : nothing}
                    ${toPassword}`;
                break;
            case 'error':
                body = html`<p class="banner" role="alert">${o.error}</p>
                    <button type="button" class="btn go oauth-retry" @click=${() => void o.start(acc)}>${t('Try again')}</button>
                    ${toPassword}`;
                break;
            default:
                body = html``;
        }
        return html`<div class="card oauth">
            <p class="who">${acc}</p>
            ${body}
        </div>`;
    }

    // ---- Provider ------------------------------------------------------------

    /**
     * The provider for sign-in and sign-up: another.im (in a web deployment
     * with a list of its own, that: state/site.ts) or any server typed,
     * and the connection by hand (host, port, STARTTLS or direct TLS, a
     * WebSocket URL), all optional, of which a browser tab, which reaches
     * the server only by a WebSocket, shows the URL alone (`webSocketOnly`);
     * then the route, directly,
     * through Tor or I2P or a SOCKS5 proxy (`aim-route-chooser`), which a
     * browser tab has no use for and does not show.
     */
    #providerScreen() {
        const ok = !this.otherServer || validServer(this.serverText);
        // Another server is named only once its name is one: never another.im
        // in its place (a host typed below is not the server's name).
        const go = !this.otherServer ? t('Use {server}', { server: this.server || site.server }) : ok ? t('Use {server}', { server: this.chosenServer }) : t('Use this provider');
        const nameNeeded = this.otherServer && !this.serverText.trim() && !!(this.serverHost.trim() || this.websocketUrl.trim());
        return html`<form
            class="card provider"
            @submit=${(e: Event) => {
                e.preventDefault();
                this.routeTold = !!routeProblem(this.chosenRoute);
                if (!ok || this.routeTold) return;
                // Seen and let stand: the person's choice, whatever could be read of the others'.
                this.#routeKnown = true;
                this.open(this.#returnTo === 'provider' ? 'menu' : this.#returnTo);
            }}
        >
            <div class="choices" role="radiogroup" aria-label=${t('Provider')}>
                ${site.servers.map(
                    (server) => html`<label class="choice">
                        ${this.#mark(server)}
                        <span class="pname"><b>${server}</b></span>
                        <input
                            type="radio"
                            name="provider"
                            class="pick-default"
                            .checked=${!this.otherServer && this.server === server}
                            @change=${() => {
                                this.#serverPicked = true;
                                this.otherServer = false;
                                this.server = server;
                            }}
                        />
                    </label>`,
                )}
                <label class="choice custom">
                    ${this.#mark(this.serverText.trim())}
                    <span class="pname">
                        <b>${t('Custom server')}</b>
                        <input
                            id="server-name"
                            type="text"
                            inputmode="url"
                            autocomplete="off"
                            autocapitalize="off"
                            spellcheck="false"
                            placeholder=${t('Enter server address here…')}
                            aria-label=${t('Custom server')}
                            aria-invalid=${nameNeeded || (this.serverText.trim() && !validServer(this.serverText)) ? 'true' : 'false'}
                            aria-describedby=${nameNeeded ? 'name-needed' : nothing}
                            .value=${this.serverText}
                            @focus=${() => (this.otherServer = this.#serverPicked = true)}
                            @input=${(e: Event) => {
                                this.serverText = (e.target as HTMLInputElement).value;
                                this.otherServer = true;
                            }}
                        />
                    </span>
                    <input type="radio" name="provider" class="pick-other" aria-label=${t('Custom server')} .checked=${this.otherServer} @change=${() => (this.otherServer = this.#serverPicked = true)} />
                </label>
            </div>
            ${nameNeeded ? html`<p class="hint name-needed" id="name-needed">${t("Type the server's name: the part of your address after @.")}</p>` : nothing}
            <button type="button" class="disclosure advanced" aria-expanded=${this.advanced ? 'true' : 'false'} aria-controls="advanced" @click=${() => (this.advanced = !this.advanced)}>
                ${t('Advanced settings')} ${icon('keyboardArrowDown', 16)}
            </button>
            ${this.advanced
                ? html`<div class="advanced-fields" id="advanced">${webSocketOnly() ? this.#webSocketField() : this.#tcpFields()}${this.#sasl2Field()}</div>`
                : nothing}
            ${routesByBrowser()
                ? nothing
                : html`<aim-route-chooser
                      ?told=${this.routeTold}
                      .proxy=${this.route.proxy}
                      .tor=${this.route.tor}
                      .i2p=${this.route.i2p}
                      @route-change=${(e: CustomEvent<RouteChangeDetail>) => {
                          this.route = e.detail;
                          this.#routeKnown = true;
                      }}
                  ></aim-route-chooser>`}
            <div class="grow"></div>
            <button type="submit" class="btn go provider-go" ?disabled=${!ok}>${go}</button>
        </form>`;
    }

    /**
     * How the scanned account is to connect, folded under its present value:
     * who knows the account goes through Tor or a proxy can say it before the
     * code, which may not say it.
     */
    #qrRoute() {
        return html`<button type="button" class="disclosure qr-route" aria-expanded=${this.qrRoute ? 'true' : 'false'} aria-controls="qr-route" @click=${() => (this.qrRoute = !this.qrRoute)}>
                ${t('Tor or proxy')} ${icon('keyboardArrowDown', 16)}
            </button>
            ${this.qrRoute || routeKind(this.route) !== 'direct'
                ? html`<aim-route-chooser
                      id="qr-route"
                      .proxy=${this.route.proxy}
                      .tor=${this.route.tor}
                      .i2p=${this.route.i2p}
                      @route-change=${(e: CustomEvent<RouteChangeDetail>) => {
                          this.route = e.detail;
                          this.#routeKnown = true;
                      }}
                  ></aim-route-chooser>`
                : nothing}`;
    }

    /** The host, port and TLS mode by hand, and the WebSocket URL that outranks them. */
    #tcpFields() {
        return html`<p class="hint">${t('Optional; found from the server name when empty.')}</p>
            <div class="row host-port">
                <label class="sr-only" for="server-host">${t('Host')}</label>
                <input
                    id="server-host"
                    type="text"
                    inputmode="url"
                    autocomplete="off"
                    placeholder=${t('Host')}
                    .value=${this.serverHost}
                    @input=${(e: Event) => (this.serverHost = (e.target as HTMLInputElement).value)}
                />
                <label class="sr-only" for="server-port">${t('Port')}</label>
                <input
                    id="server-port"
                    type="number"
                    inputmode="numeric"
                    min="1"
                    max="65535"
                    placeholder=${this.directTls ? '5223' : '5222'}
                    .value=${this.serverPort}
                    @input=${(e: Event) => (this.serverPort = (e.target as HTMLInputElement).value)}
                />
            </div>
            <div class="segmented" role="radiogroup" aria-label=${t('Encryption')}>
                <button type="button" role="radio" class="tls-start ${this.directTls ? '' : 'on'}" aria-checked=${this.directTls ? 'false' : 'true'} @click=${() => (this.directTls = false)}>
                    STARTTLS
                </button>
                <button type="button" role="radio" class="tls-direct ${this.directTls ? 'on' : ''}" aria-checked=${this.directTls ? 'true' : 'false'} @click=${() => (this.directTls = true)}>
                    ${t('Direct TLS')}
                </button>
            </div>
            ${this.#wsInput()}`;
    }

    /** The sign-in protocol's switch: off only after the warning. */
    #sasl2Field() {
        return html`<label class="sasl2-row">
                <input
                    type="checkbox"
                    class="sasl2"
                    .checked=${this.sasl2}
                    @change=${(e: Event) => void this.#setSasl2(e.target as HTMLInputElement)}
                />
                <span>${t('Modern sign-in protocol')}</span>
            </label>
            <p class="hint">${t('SASL2. Turn off only if your server needs it.')}</p>`;
    }

    async #setSasl2(box: HTMLInputElement) {
        const on = box.checked;
        const ui = this.store?.ui;
        if (!on) {
            // Still on behind its own confirm: off once that is answered yes.
            box.checked = true;
            if (!ui || !(await confirmOlderSignIn(ui))) return;
        }
        this.sasl2 = on;
    }

    /** A browser tab's whole connection: the WebSocket URL, else host-meta's. */
    #webSocketField() {
        return html`<p class="hint">${t('Optional. Leave empty to find the address from the domain.')}</p>
            ${this.#wsInput()}`;
    }

    #wsInput() {
        return html`<label class="sr-only" for="ws">${t('WebSocket URL')}</label>
            <input
                id="ws"
                type="url"
                inputmode="url"
                autocomplete="off"
                placeholder=${t('WebSocket URL')}
                .value=${this.websocketUrl}
                @input=${(e: Event) => (this.websocketUrl = (e.target as HTMLInputElement).value)}
            />`;
    }

    #screen(title: string, body: TemplateResult) {
        return html`<div class="card screen">
            ${this.#head(title, true)}
            ${this.error ? html`<p class="banner" role="alert">${this.error}</p>` : nothing}
            ${body}
        </div>`;
    }

    /** Back over a large title, as on a phone. */
    #head(title: string, back: boolean) {
        return html`<div class="head">
            ${back ? html`<button type="button" class="back" aria-label=${t('Back')} @click=${this.#back}>${icon('arrowBack', 22)}</button>` : nothing}
            <h2>${title}</h2>
        </div>`;
    }

    /** A Conversations import runs: it cannot be stopped, so its screen stays up. */
    get #importing(): boolean {
        return !!this.store && conversationsImport(this.store).importing;
    }

    #back = () => {
        if (this.pending || this.#importing) return;
        // The menu's Back, and the welcome's card's on the screen it opened with, are the host's.
        if (this.stage === 'menu' || this.#atEntry) {
            this.#emit('back', {});
            return;
        }
        const sso = this.#sso;
        if (sso?.busy) sso.cancel();
        const o = this.#oauth;
        if (this.stage === 'oauth' && o && o.stage !== 'idle') o.cancel();
        this.open('menu');
    };

    #connecting(): string {
        const acc = this.pending;
        const store = this.store;
        if (!acc || !store) return t('Connecting…');
        const accounts = accountsState(store);
        const state = accounts.connState(acc);
        // Before this attempt's first word (no state, or an earlier
        // attempt's), and between its retries, it is connecting: never a
        // bare "offline" on the button (issue #228).
        if (!state || this.#staleState !== null || state === 'disconnected' || state === 'conn-error' || state === 'auth-error') return t('Connecting…');
        return stateText(state, true, true, accounts.routeKind(acc));
    }

    /** The password sign-in from the menu, with the connection the provider screen set. */
    #onPassword = (e: Event) => {
        e.preventDefault();
        if (this.pending || !this.store) return;
        const provider = this.chosenServer || site.server;
        const target = addressTarget(this.address, provider);
        if (target.kind !== 'account') {
            this.addressProblem = t('That is not an address. It looks like name@{server}.', { server: provider });
            return;
        }
        if (!this.password || this.#routeRefused()) return;
        const detail: SignInServer = {
            host: this.serverHost.trim(),
            port: this.serverPort.trim() === '' ? 0 : Number(this.serverPort),
            directTls: this.directTls,
            // The route only when there is one, as the store sends it.
            ...routeFields(this.chosenRoute),
            ...this.#sasl2Choice(),
        };
        this.#signIn(target.jid, this.password, this.websocketUrl.trim(), detail);
    };

    /** The sign-in protocol for the store: only the older one is a choice to send. */
    #sasl2Choice(): { sasl2?: boolean } {
        return this.sasl2 ? {} : { sasl2: false };
    }

    /**
     * Send the sign-in and watch what becomes of it. An address that is
     * already an account is not added again (that would overwrite its
     * password and leave its settings as the card shows them, and a refusal
     * would remove it): the card closes and the account's page opens.
     */
    #signIn(acc: string, password: string, websocketUrl: string, server: SignInServer = {}) {
        if (!this.store) return;
        const known = [...this.store.state.accounts].find((k) => sameJid(k, acc));
        if (known) {
            this.error = '';
            this.#emit('back', {});
            this.store.ui.open('account', { acc: known, card: 'account' });
            return;
        }
        this.#watchingSignUp = false;
        // The last attempt's reason stays up while this one runs: this one's
        // outcome replaces it (an edit of the form clears it earlier).
        this.#certHeld = false;
        this.pending = acc;
        // A state may already be there from an earlier attempt with the same
        // JID (an account removed after a refusal, its removal not yet heard).
        this.#staleState = accountsState(this.store).connState(acc) || null;
        this.store.signIn(acc, password, websocketUrl, server);
        this.#emit('sign-in-pending', { acc });
        this.#watch();
    }

    /** The connection's word for the account being watched: connected ends it well, an error ends it with the banner. */
    #watch() {
        this.rev++;
        const acc = this.pending;
        const store = this.store;
        if (!acc || !store) return;
        const accounts = accountsState(store);
        const state = accounts.connState(acc);
        if (state !== 'connected' && this.#certificateHold(acc, state)) return;
        // An earlier attempt's word, still standing: not this attempt's.
        if (this.#staleState !== null) {
            if (state === this.#staleState) return;
            this.#staleState = null;
        }
        if (state === 'connected') {
            this.pending = '';
            this.error = '';
            this.#certHeld = false;
            // `signedUp`: a new account, rather than one signed into.
            this.#emit('signed-in', this.#watchingSignUp ? { acc, signedUp: true } : { acc });
            this.#watchingSignUp = false;
            return;
        }
        if (state === 'auth-error' || state === 'conn-error') {
            const error =
                state === 'auth-error'
                    ? // The sign-in protocol's refusal says where its switch is.
                      accounts.signInProtocolProblem(acc, 'signin') || t('Wrong username or password.')
                    : t('The server could not be reached. Check the server name and your connection.');
            this.#fail(acc, error);
        }
    }

    /** The attempt is undone, so the same form corrects it; an account that never connected has nothing worth keeping. */
    #fail(acc: string, error: string) {
        if (!this.store) return;
        this.pending = '';
        this.error = error;
        this.#certHeld = false;
        accountsState(this.store).remove(acc);
        this.#emit('sign-in-failed', { acc, error });
    }

    /**
     * The certificate prompt's part in a sign-in (issue #227): the
     * connection refused the server's certificate, and the prompt asks the
     * user about it. Until it is answered the attempt waits, whatever the
     * session's own retries report meanwhile, and the account stays -- the
     * answer is the account's, and its removal would take the question
     * away. The banner says what was refused. Trust or Ignore reconnects
     * (the backend's), and the attempt goes on from there; Cancel ends it,
     * the certificate's reason left up. True while the watch has nothing
     * more to do.
     */
    #certificateHold(acc: string, state: string): boolean {
        if (!this.store) return false;
        const certs = certificates(this.store);
        const asked = certs.questionFor(acc);
        if (asked) {
            this.#certHeld = true;
            this.#staleState = null;
            this.error = certificateError(asked);
            return true;
        }
        if (!this.#certHeld) return false;
        this.#certHeld = false;
        if (certs.settled(acc) === 'dismissed') {
            this.#fail(acc, this.error);
            return true;
        }
        // Answered: the refusal standing from before the answer is not the reconnect's.
        this.#staleState = state === 'conn-error' || state === 'auth-error' ? state : null;
        return this.#staleState !== null;
    }

    // ---- Sign in via SSO: the broker ---------------------

    get #sso(): SsoLogin | null {
        return this.store && buildConfig.auth.sso ? ssoLogin(this.store) : null;
    }

    /** The broker the screen would start with: the build's, or the one chosen. */
    #brokerChosen(sso: SsoLogin): string {
        if (this.otherBroker === null) {
            // Untouched: the setting stands, when there is one.
            return sso.brokerUrl && sso.brokerUrl !== sso.defaultBrokerUrl ? sso.brokerUrl : sso.defaultBrokerUrl;
        }
        // "Another broker…" starts from the address in force, which the field shows until something else is typed.
        return this.otherBroker ? (this.brokerText ?? sso.brokerUrl).trim() : sso.defaultBrokerUrl;
    }

    /** Whether "Another broker…" is chosen: as touched, else as the setting stands. */
    #otherBroker(sso: SsoLogin): boolean {
        return this.otherBroker ?? (sso.brokerUrl !== '' && sso.brokerUrl !== sso.defaultBrokerUrl);
    }

    /** The broker chooser: the build's address, or another, the way the Jabber screen chooses its server. */
    #brokerChooser(sso: SsoLogin, busy: boolean) {
        const other = this.#otherBroker(sso);
        const typed = this.brokerText ?? (other ? sso.brokerUrl : '');
        const ok = !other || typed.trim() === '' || sso.brokerUrlAllowed(typed);
        const dflt = sso.defaultBrokerUrl;
        return html`<div class="field">
                <label class="top" for="broker-choice">${t('Sign-in broker')}</label>
                <select
                    id="broker-choice"
                    ?disabled=${busy}
                    @change=${(e: Event) => {
                        const v = (e.target as HTMLSelectElement).value;
                        if (v === '*') {
                            this.otherBroker = true;
                            void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#broker')?.focus());
                        } else {
                            // Back to the build's address, for good: the setting goes with the choice.
                            this.otherBroker = false;
                            this.brokerText = null;
                            sso.setBrokerUrl('');
                        }
                        this.error = '';
                    }}
                >
                    <option value=${dflt} ?selected=${!other}>${brokerLabel(dflt)}</option>
                    <option value="*" ?selected=${other}>${t('Another broker…')}</option>
                </select>
            </div>
            ${other
                ? html`<div class="field">
                          <label class="top" for="broker">${t('Broker address')}</label>
                          <input
                              id="broker"
                              type="url"
                              inputmode="url"
                              autocomplete="off"
                              autocapitalize="off"
                              spellcheck="false"
                              aria-invalid=${ok ? 'false' : 'true'}
                              placeholder=${dflt}
                              ?disabled=${busy}
                              .value=${typed}
                              @input=${(e: Event) => {
                                  this.brokerText = (e.target as HTMLInputElement).value;
                                  this.error = '';
                              }}
                          />
                      </div>
                      <p class="hint">${t('The server that signs you in: https, or plain http on this machine only.')}</p>`
                : nothing}`;
    }

    #startBroker(sso: SsoLogin) {
        const url = this.#brokerChosen(sso);
        if (!url || !sso.brokerUrlAllowed(url)) {
            this.error = t('That broker address is not allowed: https, or plain http on this machine only.');
            return;
        }
        // The default is stored as "", so a build's own broker never sticks as a setting.
        if (!sso.setBrokerUrl(url === sso.defaultBrokerUrl ? '' : url)) {
            this.error = t('That broker address is not allowed: https, or plain http on this machine only.');
            return;
        }
        if (this.#routeRefused()) return;
        this.error = '';
        // The code's way to the broker and the account's; the broker's page is the browser's.
        void sso.start(this.chosenRoute);
        this.#emit('sso-started', { broker: url });
    }

    #ssoScreen() {
        const sso = this.#sso;
        if (!sso) return html`<p class="hint">${t('Signing in is not available here.')}</p>`;
        const busy = sso.busy;
        let status = '';
        if (sso.stage === 'browser') status = t('Finish signing in in your browser, then come back here.');
        else if (sso.stage === 'exchanging') status = t('Setting up your account…');
        const failed = !busy && sso.stage === 'error' && sso.error;
        const url = this.#brokerChosen(sso);
        const ready = !busy && url !== '' && sso.brokerUrlAllowed(url);
        return html`<div class="card sso">
            ${this.#brokerChooser(sso, busy)}
            <p class="hint">${t('You sign in on the broker’s own page.')}</p>
            ${status ? html`<p class="status" role="status">${status}</p>` : nothing}
            ${failed ? html`<p class="banner" role="alert">${sso.error}</p>` : nothing}
            ${busy
                ? html`<div class="link-row">
                      ${sso.stage === 'browser'
                          ? html`<button type="button" class="disclosure again" @click=${() => sso.reopen()}>
                                ${t('Open the sign-in page again')}
                            </button>`
                          : nothing}
                      <button type="button" class="btn btn--quiet sso-cancel" @click=${() => sso.cancel()}>${t('Cancel')}</button>
                  </div>`
                : html`<button type="button" class="btn go sso-go" ?disabled=${!ready} @click=${() => this.#startBroker(sso)}>
                      ${t('Continue')}
                  </button>`}
        </div>`;
    }

    // ---- Create an account --------------------------------------------------

    get #registration(): Registration | null {
        if (!this.#reg && this.store) {
            const reg = new Registration(this.store);
            this.#reg = reg;
            this.#offReg = reg.subscribe(() => this.#registered(reg));
        }
        return this.#reg;
    }

    #dropRegistration() {
        this.#offReg?.();
        this.#offReg = undefined;
        try {
            this.#reg?.dispose();
        } catch {
            // A backend already stopped has no session left to cancel.
        }
        this.#reg = null;
        this.#drawn = null;
        this.#repeatTyped = '';
        this.#signedUp = false;
        this.#asked = '';
    }

    #registered(reg: Registration) {
        this.rev++;
        // Unknown, used or expired: no reload tries it again.
        if (reg.invitation === 'refused' && this.store) accountInvites(this.store).refused();
        if (reg.state !== 'registered' || this.#signedUp) return;
        const acc = reg.registeredJid;
        if (!acc) return;
        this.#signedUp = true;
        if (this.store) accountInvites(this.store).made(acc);
        // The password went in as an answer, so it is read back out of the
        // form rather than kept beside it; the new account signs in as any,
        // by the route the sign-up went (libtacky would dial it directly).
        this.#signIn(acc, reg.registeredPassword, reg.url, { ...routeFields(reg.route), ...this.#sasl2Choice() });
        this.#watchingSignUp = true;
    }

    #register() {
        const reg = this.#registration;
        if (!reg) return html`<p class="hint">${t('Accounts cannot be created here.')}</p>`;
        const busy = reg.busy || !!this.pending;
        const server = this.chosenServer;
        const invite = this.store ? accountInvites(this.store).for(server) : null;
        const refused = reg.invitation === 'refused';
        // Over the button that was pressed once there is a form: over the form it is out of sight on a small screen.
        const refusal = reg.refusal ? html`<p class="banner register-error" role="alert">${this.#refusal(reg)}</p>` : nothing;
        return html`<div class="card register">
            ${this.#providerRow()}
            ${invite && !refused ? html`<p class="status invited">${invite.inviter ? t('Invited by {jid}', { jid: invite.inviter }) : t('With an invitation')}</p>` : nothing}
            ${reg.form
                ? nothing
                : html`${reg.invitation ? nothing : html`<p class="status">${this.#blurb(reg)}</p>`}
                      ${(reg.state === 'failed' && !reg.invitation) || (reg.state === 'idle' && this.#asked === this.#askKey)
                          ? html`<button type="button" class="btn go continue" ?disabled=${busy || !validServer(server)} @click=${() => this.#ask()}>
                                ${t('Try again')}
                            </button>`
                          : nothing}`}
            ${reg.form ? nothing : refusal}
            ${!this.#routeKnown && this.store && accountsState(this.store).routeUnread
                ? html`<p class="banner route-unread" role="alert">${t('Could not read how your accounts connect.')}</p>
                      <button type="button" class="btn go read-routes" @click=${() => this.store && accountsState(this.store).readRoutes()}>${t('Try again')}</button>`
                : nothing}
            ${reg.form
                ? html`<aim-data-form
                          .form=${this.#formFor(reg)}
                          .media=${reg.media}
                          .locked=${reg.invitedName ? ['username'] : []}
                          .problems=${this.#problems(reg)}
                          .notes=${reg.pictureNote === 'new' ? { [reg.pictureVar]: t('This picture is new: type what it shows.') } : {}}
                          ?busy=${busy}
                          bare
                          @answers-change=${(e: CustomEvent<{ complete: boolean }>) => {
                              this.formComplete = e.detail.complete;
                              this.formProblem = '';
                              // Typed while a fresh form is on its way: that one takes it.
                              if (reg.state !== 'connecting') return;
                              this.#typing = true;
                              reg.keep(this.#answers() ?? {});
                          }}
                          @submit-form=${(e: CustomEvent<{ values: Record<string, string[]> }>) => this.#onSubmitForm(reg, e)}
                          @incomplete=${(e: CustomEvent<{ fields: Array<{ label: string }> }>) =>
                              (this.formProblem = t('Fill in the required fields first: {fields}', {
                                  fields: e.detail.fields.map((f) => f.label || t('a required field')).join(', '),
                              }))}
                          @cancel-form=${this.#back}
                      ></aim-data-form>
                      ${this.#challengeNote(reg)}
                      ${this.formProblem ? html`<p class="banner form-problem" role="alert">${this.formProblem}</p>` : nothing}
                      ${refusal}
                      <button
                          type="button"
                          class="btn go register-go"
                          ?disabled=${busy || reg.state === 'registered' || !this.formComplete}
                          @click=${() => this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.submit()}
                      >
                          ${reg.sending ? t('Creating…') : t('Create account')}
                      </button>
                      ${reg.state === 'registered' && this.pending ? html`<p class="status" role="status">${this.#connecting()}</p>` : nothing}
                      <button type="button" class="disclosure refresh" ?disabled=${busy} @click=${() => reg.retry(this.#answers())}>
                          ${t('Refresh form')}
                      </button>`
                : nothing}
            ${busy || (invite && !refused) || reg.state === 'registered' ? nothing : this.#inviteField(reg)}
        </div>`;
    }

    /** What is wrong with an answer, for its box: the name's, or the picture's, whose new one is on its way or here. */
    #problems(reg: Registration): Record<string, string> {
        if (reg.nameRefused) return { username: reg.nameRefused === 'forbidden' ? t('This name is reserved or not allowed. Try another.') : t('The server did not accept this name. Try another.') };
        if (reg.pictureNote !== 'wrong') return {};
        const late = t('The answer was wrong or came too late.');
        return { [reg.pictureVar]: reg.state === 'ready' ? `${late} ${t('This picture is new: type what it shows.')}` : late };
    }

    /** What the last render said of the answers, and whether something was typed since the fresh form was asked for. */
    #told = '';
    #typing = false;

    /**
     * What came of Create account, brought into view: the refusal over the
     * button, or the field it is about. A new picture's box gets the caret,
     * unless something else is being typed.
     */
    #tell(reg: Registration | null) {
        const picture = reg?.form && reg.state === 'ready' ? reg.pictureNote : '';
        const told = reg?.form ? [picture, reg.nameRefused, reg.refusal, this.formProblem].join('\n') : '';
        if (told === this.#told) return;
        this.#told = told;
        const typing = this.#typing;
        if (!reg?.form || !told.trim()) {
            this.#typing = false;
            return;
        }
        const form = this.renderRoot.querySelector<AimDataForm>('aim-data-form');
        const field = picture ? reg.pictureVar : reg.nameRefused ? 'username' : '';
        this.#typing = false;
        if (field) void form?.updateComplete.then(() => form.reveal(field, !!picture && !typing));
        else this.renderRoot.querySelector('.register-error, .form-problem')?.scrollIntoView?.({ block: 'nearest' });
    }

    /** Why the server refused, an invitation missing or not taken in our words. */
    #refusal(reg: Registration): string {
        if (reg.invitation === 'needed') return t('{server} makes accounts by invitation only.', { server: reg.host });
        if (reg.invitation === 'refused') return t('The invitation could not be accepted: {error}', { error: reg.refusal });
        return reg.refusal;
    }

    /** "I have an invitation": folded away unless the server wants one, or another than the one it refused. */
    #inviteField(reg: Registration) {
        const refused = reg.invitation === 'refused';
        if (!this.inviteField && !reg.invitation) {
            return html`<button type="button" class="disclosure have-invite" @click=${() => (this.inviteField = true)}>${t('I have an invitation')}</button>`;
        }
        return html`${refused ? html`<p class="hint">${t('An invitation works once, for a few days. Ask for a new one.')}</p>` : nothing}
            <aim-signin-qr invitation @account-invite=${this.#onInvite}></aim-signin-qr>
            ${refused
                ? html`<button type="button" class="disclosure without-invite" @click=${this.#withoutInvite}>${t('Continue without an invitation')}</button>`
                : nothing}`;
    }

    #withoutInvite = () => {
        if (this.store) accountInvites(this.store).without();
        this.#ask();
    };

    /** The proof of work tacky answers, and the switch to the picture and back where the server offers both. */
    #challengeNote(reg: Registration) {
        if (!reg.challenges.includes('pow')) return nothing;
        const pow = reg.challenge === 'pow';
        return html`${pow
                ? html`<p class="status pow-note">
                      ${reg.sending
                          ? t('Your device is passing the server’s check…')
                          : t('A short calculation proves you are not a robot; nothing to type.')}
                  </p>`
                : nothing}
            ${reg.challenges.includes('captcha')
                ? html`<button type="button" class="disclosure ${pow ? 'use-picture' : 'use-pow'}" ?disabled=${reg.busy} @click=${() => reg.usePicture(pow)}>
                      ${pow ? t('Read a picture instead') : t('Let the device prove it instead')}
                  </button>`
                : nothing}`;
    }

    #hasPassword(reg: Registration): boolean {
        return !!reg.form?.fields.some((f) => fieldVar(f) === 'password');
    }

    /**
     * The form to draw: the server's, with Repeat password as a required
     * field of its own right after `password`, so it is spaced, marked and
     * submitted by Enter as the rest are. Built once per form object: the
     * data form reseeds its answers from a new one. The field is the card's
     * check only; `#onSubmitForm` and `#answers` keep it from the server.
     */
    #formFor(reg: Registration): DataForm | null {
        const form = reg.form;
        if (!form) return null;
        if (this.#drawn?.of !== form) {
            const at = form.fields.findIndex((f) => fieldVar(f) === 'password');
            let fields = form.fields;
            if (at >= 0 && !form.fields.some((f) => fieldVar(f) === REPEAT_VAR)) {
                const repeat: FormField = {
                    var: REPEAT_VAR,
                    type: 'text-private',
                    label: t('Repeat password'),
                    required: true,
                    value: this.#repeatTyped ? [this.#repeatTyped] : [],
                    options: [],
                };
                fields = [...form.fields.slice(0, at + 1), repeat, ...form.fields.slice(at + 1)];
            }
            this.#drawn = { of: form, form: fields === form.fields ? form : { ...form, fields } };
        }
        return this.#drawn.form;
    }

    /** The answers typed, for a refreshed form to take back -- without the repeated password, which is not the server's. */
    #answers(): Record<string, string[]> | undefined {
        const all = this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers;
        if (!all) return undefined;
        const { [REPEAT_VAR]: repeat, ...values } = all;
        if (repeat) this.#repeatTyped = repeat[0] ?? '';
        return values;
    }

    #onSubmitForm(reg: Registration, e: CustomEvent<{ values: Record<string, string[]> }>) {
        const { [REPEAT_VAR]: repeat, ...values } = e.detail.values;
        if (this.#hasPassword(reg)) {
            this.#repeatTyped = repeat?.[0] ?? '';
            if ((values.password?.[0] ?? '') !== this.#repeatTyped) {
                this.formProblem = t('The passwords do not match.');
                return;
            }
        }
        this.formProblem = '';
        reg.submit(values);
    }

    #blurb(reg: Registration): string {
        if (reg.state === 'connecting') return t('Asking {host} what it needs…', { host: reg.host });
        if (reg.state === 'registered' && !reg.registeredJid) {
            return t('The account was created, but the server gave no username, so it could not be added here.');
        }
        return t('Not every server lets you sign up; the default one does.');
    }

    /** Ask the provider what it needs: by itself on opening Create an account, and on Try again. */
    #ask() {
        const server = this.chosenServer;
        if (!validServer(server)) {
            this.error = t('That is not a server name.');
            return;
        }
        // Asked once the route is known (updated).
        if (!this.#routeKnown) return;
        this.#asked = this.#askKey;
        const invites = this.store ? accountInvites(this.store) : null;
        invites?.goes(routeKind(this.chosenRoute));
        if (this.#routeRefused()) return;
        this.error = '';
        this.#registration?.start(server, this.websocketUrl.trim(), this.chosenRoute, invites?.for(server) ?? null);
    }

    /** What the sign-up asked last: the server and the route, either of which changed asks again. */
    get #askKey(): string {
        const r = this.chosenRoute;
        return `${this.chosenServer}|${r.proxy}|${r.tor ? 1 : 0}|${r.i2p ? 1 : 0}`;
    }

    /** Whether the last render had the password field, so its coming is noticed once. */
    #hadPassword = false;

    override updated() {
        // Taken away with a redraw still due: a sign-up begun now would be nobody's.
        if (!this.isConnected) return;
        const reg = this.stage === 'register' ? this.#registration : null;
        if (reg && this.#routeKnown && reg.state === 'idle' && !reg.form && this.#asked !== this.#askKey) this.#ask();
        this.#tell(reg);
        this.#focusPassword();
    }

    /**
     * The password field come up ("Use address and password", a server with
     * no sign-in page, no way back from one): the caret goes into it, or into
     * the address while that is empty. The button that had the focus is
     * gone, and with nothing focused the keys would go to the chat's
     * composer behind the sheet. Not while another field of the card's is
     * being typed in.
     */
    #focusPassword() {
        const pw = this.renderRoot.querySelector<HTMLInputElement>('#pw');
        const came = !!pw && !this.#hadPassword;
        this.#hadPassword = !!pw;
        if (!pw || !came) return;
        const address = this.renderRoot.querySelector<HTMLInputElement>('#address');
        let active: Element | null = null;
        try {
            active = (this.renderRoot as ShadowRoot).activeElement;
        } catch {
            // happy-dom's getter throws on a focused node the render removed; nothing is focused then.
        }
        if (active && active !== address && active.matches('input, textarea, select')) return;
        (address && !this.address.trim() ? address : pw).focus();
    }

    #emit(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-card': AimSignInCard;
    }
}
