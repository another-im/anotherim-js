import type { Args, JsonValue } from '../frames.js';
import { ACCOUNT } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Certificates that do not verify (libtacky's CERTPIN, certtrust.tcl): the
 * account's answers (`account certificates` and the rest) and the
 * installation's for the requests of no account (`setting certificates`),
 * kept as certtrust.tcl keeps them, one record per host, in its words.
 *
 * The mock's one server with a certificate nobody vouches for is
 * `selfsigned.example`: an account there is refused at every connect
 * (`account <CertificateUntrusted>`, the connect failing as before) until
 * its certificate is pinned or accepted for the week, and an answer
 * reconnects it, as libtacky's does. Any other refusal comes on demand:
 *
 *     anotherim.backend.notify('mock', 'certificate', { acc: 'ann@another.im', host: 'upload.another.im', source: 'https' })
 *     anotherim.backend.notify('mock', 'certificate', { app: 1, host: 'sso.another.im' })
 *
 * `app: 1` is the installation's (`setting <CertificateUntrusted>`, a
 * request of no account); `sha256` presents another certificate than the
 * host's usual one, which a pin or a running exception there turns into a
 * `changed` refusal; `reason` is the verifier's (self_signed by default).
 */

/** The domain whose certificate the mock's verifier never accepts by itself. */
export const SELF_SIGNED = 'selfsigned.example';

/** account.tcl's CERT_IGNORE_SECONDS: how long an exception lasts. */
const IGNORE_SECONDS = 7 * 24 * 3600;

interface CertRecord {
    sha256: string;
    trusted_at: number;
    ignore_until: number;
    ignored_at: number;
    ignore_sha256: string;
    pin_use: string;
}

interface Holder {
    /** host -> what the user answered. */
    records: Map<string, CertRecord>;
    /** host -> the fingerprint the last refusal showed, and the sources it came from (certtrust `shown`, LastCert). */
    shown: Map<string, { sha256: string; sources: Set<string> }>;
}

/** The answers of an account, or of the installation under ''. */
function holder(ctx: Pick<MockContext, 'state'>, scope: string): Holder {
    const all = (ctx.state.get('certificates') ?? new Map()) as Map<string, Holder>;
    ctx.state.set('certificates', all);
    let h = all.get(scope.toLowerCase());
    if (!h) all.set(scope.toLowerCase(), (h = { records: new Map(), shown: new Map() }));
    return h;
}

const now = (): number => Math.floor(Date.now() / 1000);

/** certtrust.tcl `host`: trimmed, ASCII case not counting. */
function hostArg(args: Args): string {
    const host = String(args.host ?? '').trim().toLowerCase();
    if (!host) throw new Error('-host is required');
    return host;
}

/** certtrust.tcl `fingerprint`: AB:CD:... from any spelling of 32 bytes of hex. */
function fingerprint(raw: unknown): string {
    if (raw === undefined || raw === null) throw new Error('-sha256 is required');
    const hex = String(raw).replace(/[: ]/g, '').toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(hex)) throw new Error(`-sha256 is not a SHA-256 fingerprint: ${String(raw)}`);
    return hex.match(/../g)!.join(':');
}

/** A host's own certificate, the same every run: a stand-in for its leaf's digest. */
export function mockCertOf(host: string): string {
    let h = 2166136261;
    const bytes: string[] = [];
    for (let i = 0; i < 32; i++) {
        for (const ch of `${host}#${i}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
        bytes.push((h & 0xff).toString(16).padStart(2, '0').toUpperCase());
    }
    return bytes.join(':');
}

function blank(): CertRecord {
    return { sha256: '', trusted_at: 0, ignore_until: 0, ignored_at: 0, ignore_sha256: '', pin_use: '' };
}

/** certtrust.tcl `pins_for`: whether the record pins a leaf for the use. */
function pinsFor(r: CertRecord, use: string): boolean {
    return !!r.sha256 && (r.pin_use === '' || r.pin_use === use);
}

/** Whether what is held lets the certificate through by itself: its pin, or an exception for it that runs. */
function accepted(r: CertRecord | undefined, use: string, fp: string): boolean {
    if (!r) return false;
    if (pinsFor(r, use) && r.sha256 === fp) return true;
    return r.ignore_until > now() && r.ignore_sha256 === fp;
}

/**
 * A refusal told and remembered, as certtrust.tcl `judge` words it: changed
 * when a pin for the host, or an exception there that runs, held another
 * certificate; the shown fingerprint is what `ignore_certificate_errors`
 * answers.
 */
function refuse(ctx: MockContext, scope: string, source: string, host: string, fp: string, reason: string): void {
    const h = holder(ctx, scope);
    const r = h.records.get(host);
    let changed = false;
    let previous = '';
    let ended = false;
    if (r) {
        ended = r.ignore_until > 0 && r.ignore_until <= now();
        if (pinsFor(r, source) && r.sha256 !== fp) {
            changed = true;
            previous = r.sha256;
        } else if (r.ignore_until > 0 && !ended && r.ignore_sha256 !== '' && r.ignore_sha256 !== fp) {
            changed = true;
            previous = r.ignore_sha256;
        }
    }
    const was = h.shown.get(host);
    h.shown.set(host, { sha256: fp, sources: new Set([...(was?.sha256 === fp ? was.sources : []), source]) });
    const report: Record<string, JsonValue> = {
        source,
        host,
        reason,
        sha256: fp,
        subject: `CN=${host}`,
        issuer: reason === 'self_signed' ? `CN=${host}` : 'CN=Mock Intermediate CA, O=Nobody',
        not_before: now() - 30 * 24 * 3600,
        not_after: reason === 'expired' ? now() - 24 * 3600 : now() + 335 * 24 * 3600,
        detail: reason === 'self_signed' ? 'invalid peer certificate: UnknownIssuer' : `invalid peer certificate: ${reason}`,
        changed,
        previous_sha256: previous,
        exception_ended: ended,
    };
    if (scope) ctx.emit('account', 'CertificateUntrusted', { acc: scope, ...report });
    else ctx.emit('setting', 'CertificateUntrusted', report);
}

/**
 * The refusal an account's connect meets, told, or false when its server's
 * certificate goes through: only an account at `selfsigned.example`, whose
 * certificate nothing but the user's answer accepts.
 */
export function mockCertRefusesConnect(ctx: MockContext, acc: string): boolean {
    const host = acc.slice(acc.indexOf('@') + 1).toLowerCase();
    if (host !== SELF_SIGNED && !host.endsWith(`.${SELF_SIGNED}`)) return false;
    const fp = mockCertOf(host);
    if (accepted(holder(ctx, acc).records.get(host), 'xmpp', fp)) return false;
    refuse(ctx, acc, 'xmpp', host, fp, 'self_signed');
    return true;
}

/** account.tcl `Require`, then the account's or the installation's answers. */
function scoped(ctx: MockContext, args: Args, app: boolean): string {
    if (app) return '';
    const acc = String(args.acc ?? '');
    if (ctx.account?.(acc) === 'none') throw new Error(`Account doesn't exist: ${acc}`);
    return acc;
}

function listing(h: Holder): JsonValue {
    return [...h.records].map(([host, r]) => ({
        host,
        sha256: r.sha256,
        trusted_at: r.trusted_at,
        ignore_until: r.ignore_until,
        ignored_at: r.ignored_at,
        ignore_sha256: r.ignore_sha256,
        pin_use: r.pin_use,
        expired: r.ignore_until > 0 && r.ignore_until <= now(),
    }));
}

/*
 * The pin: that leaf alone from now on, an exception there ended with it,
 * for the use the refusals of it came from (`-source`, else theirs when
 * they all came from one, else both). An enabled account dials again.
 */
function trust(ctx: MockContext, args: Args, app: boolean): JsonValue {
    const scope = scoped(ctx, args, app);
    const host = hostArg(args);
    const fp = fingerprint(args.sha256);
    let use = '';
    if (!app) {
        const source = String(args.source ?? '');
        if (source && source !== 'xmpp' && source !== 'https') throw new Error(`-source must be xmpp or https: ${source}`);
        const shown = holder(ctx, scope).shown.get(host);
        use = source || (shown?.sha256 === fp && shown.sources.size === 1 ? [...shown.sources][0]! : '');
    }
    holder(ctx, scope).records.set(host, { ...blank(), sha256: fp, trusted_at: now(), pin_use: use });
    if (!app) answered(ctx, scope);
    return app ? { host, sha256: fp } : { host, sha256: fp, pin_use: use };
}

/*
 * The week's exception, bound to the certificate the last refusal for the
 * host showed, and refused for any other: a dialog answered late must not
 * accept a certificate the user never saw. A pin there stays.
 */
function ignore(ctx: MockContext, args: Args, app: boolean): JsonValue {
    const scope = scoped(ctx, args, app);
    const host = hostArg(args);
    const h = holder(ctx, scope);
    const shown = h.shown.get(host);
    if (!shown) throw new Error(`No certificate of ${host} was refused: ignore_certificate_errors answers a <CertificateUntrusted>, for the certificate it named`);
    let fp = shown.sha256;
    if (args.sha256 !== undefined) {
        const asked = fingerprint(args.sha256);
        if (asked !== fp) throw new Error(`The certificate last refused for ${host} is ${fp}, not ${asked}: ignore_certificate_errors answers the last <CertificateUntrusted> for the host`);
        fp = asked;
    }
    const at = now();
    const rec = { ...blank(), ...h.records.get(host), ignore_until: at + IGNORE_SECONDS, ignored_at: at, ignore_sha256: fp };
    h.records.set(host, rec);
    if (!app) answered(ctx, scope);
    return rec.ignore_until;
}

/** account.tcl `CertAnswered`: asked afresh next time, and an enabled account dials with the answer. */
function answered(ctx: MockContext, acc: string): void {
    if (ctx.account?.(acc) === 'enabled') ctx.later(() => ctx.reenable?.(acc), 10);
}

/** Both answers forgotten for the host: its next certificate is judged as any other's. No reconnect. */
function untrust(ctx: MockContext, args: Args, app: boolean): JsonValue {
    const scope = scoped(ctx, args, app);
    const host = hostArg(args);
    const h = holder(ctx, scope);
    h.records.delete(host);
    h.shown.delete(host);
    return '';
}

mockHandler('account.certificates', (args, ctx) => listing(holder(ctx, scoped(ctx, args, false))));
mockHandler('account.trust_certificate', (args, ctx) => trust(ctx, args, false));
mockHandler('account.ignore_certificate_errors', (args, ctx) => ignore(ctx, args, false));
mockHandler('account.untrust_certificate', (args, ctx) => untrust(ctx, args, false));
mockHandler('setting.certificates', (_args, ctx) => listing(holder(ctx, '')));
mockHandler('setting.trust_certificate', (args, ctx) => trust(ctx, args, true));
mockHandler('setting.ignore_certificate_errors', (args, ctx) => ignore(ctx, args, true));
mockHandler('setting.untrust_certificate', (args, ctx) => untrust(ctx, args, true));

mockHandler('mock.certificate', (args, ctx) => {
    const app = args.app === true || args.app === 1 || args.app === '1';
    const scope = app ? '' : String(args.acc ?? ACCOUNT);
    const host = String(args.host ?? '').trim().toLowerCase() || (app ? 'sso.another.im' : scope.slice(scope.indexOf('@') + 1));
    const source = app ? 'https' : String(args.source ?? 'xmpp');
    const fp = args.sha256 === undefined ? mockCertOf(host) : fingerprint(args.sha256);
    refuse(ctx, scope, source, host, fp, String(args.reason ?? 'self_signed'));
    return null;
});
