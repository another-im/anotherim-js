// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'lit';
import {
    chatMode,
    isHybridHex,
    keyHex,
    pqChatFields,
    pqState,
    pqTrustFields,
    sameKey,
} from '../src/protocol/omemo-pq.js';
import { MOCK_OWN_HFP, MOCK_PQ_PEER, MOCK_PQ_PHONE_HFP, MOCK_PQ_TABLET_NEW_HFP } from '../src/protocol/mock/omemo.js';
import { chatStateFrom, omemoChats } from '../src/state/omemo-chat.js';
import { accountsState } from '../src/state/accounts.js';
import { needsReview, omemoDevices, profileNames, type OmemoDevice, type OmemoDevices, type TrustChoice } from '../src/state/omemo.js';
import { unreachableReason } from '../src/state/omemo-room.js';
import { classify } from '../src/state/deep-link.js';
import { omemoVersionLabel } from '../src/views/omemo-version.js';
import { shield, shieldFill, shieldLabel, shieldTitle } from '../src/views/shield.js';
import { modeWord, type AimTrustList } from '../src/views/trust-list.js';
import { encryptionReason, encryptionTitle } from '../src/views/encryption-info.js';
import { failReasonText } from '../src/views/message-row.js';
import { modernOnlyRow, setPq } from '../src/views/modern-only.js';
import { codeKey, omemoQrUri, parseOmemoQr, verifyHybrids, verifyScanned, type AimVerifyKeys } from '../src/views/verify-keys.js';
import '../src/views/trust-list.js';
import '../src/views/verify-keys.js';
import { rig, until } from './views2-cov-helpers.js';
import { fakeBackend, flush } from './fake-transport.js';
import { Store } from '../src/state/store.js';
import { installPqNotices } from '../src/state/omemo-pq-notices.js';

/*
 * PQ-OMEMO2 in the app (monocles' OMEMO-PQXDH, libtacky's profile `pq`):
 * the bindings' readers, the words and shields, the per-chat switch that
 * never falls back by itself, the key list's hybrid fingerprint and pin
 * states, and the §10.1 codes -- emitted with omemo-pq-sid/-hfp, and a
 * scanned hybrid fingerprint the only thing that verifies (or re-pins) a
 * device's post-quantum key.
 */

const KEY = '05' + '1b'.repeat(32);
const HFP = 'ab'.repeat(64);

afterEach(() => {
    document.body.replaceChildren();
});

describe('the bindings', () => {
    it('read the mode, the trust row and the chat state, defaulting what is absent', () => {
        expect([chatMode('pq'), chatMode('modern'), chatMode('legacy'), chatMode('v3'), chatMode(undefined)]).toEqual(['pq', 'modern', 'legacy', 'auto', 'auto']);
        expect(pqTrustFields({})).toEqual({ pqFingerprint: '', pqPin: 'none', pqNewFingerprint: '', pqVerified: false, pqOutdated: false, pqRefused: '' });
        expect(pqTrustFields({ pq_refused: 'invalid' }).pqRefused).toBe('invalid');
        expect(pqTrustFields({ pq_refused: 'whatever' }).pqRefused).toBe('');
        expect(pqTrustFields({ pq_fingerprint: 'AB CD', pq_pin: 'changed', pq_new_fingerprint: 'EF', pq_verified: 1, pq_outdated: 'true', pq_refused: 'outdated' })).toEqual({
            pqFingerprint: 'abcd',
            pqPin: 'changed',
            pqNewFingerprint: 'ef',
            pqVerified: true,
            pqOutdated: true,
            pqRefused: 'outdated',
        });
        expect(pqTrustFields({ pq_pin: 'bogus' }).pqPin).toBe('none');
        expect(pqChatFields({})).toEqual({});
        expect(pqChatFields({ pq_missing: ['a@b', 3], pq_identity_changed: ['c@d'] })).toEqual({ pqMissing: ['a@b'], pqChanged: ['c@d'] });
        const st = chatStateFrom({ enabled: 1, profiles: ['pq'], pq_missing: ['a@b'] });
        expect(st.pqMissing).toEqual(['a@b']);
        expect(pqState(st)).toBe(true);
        expect(pqState(chatStateFrom({ enabled: 1, profiles: ['v2'] }))).toBe(false);
        expect(pqState({ profiles: [], pqChanged: ['x@y'] })).toBe(true);
    });

    it('compare classical keys with or without the type byte, and know a hybrid fingerprint', () => {
        expect(keyHex(KEY)).toBe('1b'.repeat(32));
        expect(keyHex('AB cd')).toBe('abcd');
        expect(sameKey(KEY, '1B'.repeat(32))).toBe(true);
        expect(sameKey('', '')).toBe(false);
        expect(isHybridHex(HFP)).toBe(true);
        expect(isHybridHex(HFP.slice(2))).toBe(false);
    });
});

describe('the words and the shield', () => {
    it('name PQ-OMEMO2, alone in a send and first beside the others on a device', () => {
        expect(omemoVersionLabel(['pq'])).toBe('PQ-OMEMO2');
        expect(omemoVersionLabel(['v2'])).toBe('OMEMO 2');
        expect(profileNames(['pq', 'v2', 'legacy'])).toEqual(['PQ-OMEMO2', 'OMEMO 2', 'OMEMO 0.3']);
        expect(modeWord(['pq'])).toBe('PQ-OMEMO2');
        expect(modeWord(['pq', 'v2'])).toBe('PQ-OMEMO2 + OMEMO 0.9');
        expect(shieldFill(['pq'])).toBe('pq');
        expect(shieldFill(['v2'])).toBe('solid');
        expect(shieldLabel('verified', ['pq'])).toBe('PQ-OMEMO2 · keys verified');
        expect(shieldTitle('Phone', 'Verified', ['pq'])).toBe('Phone · Verified (PQ-OMEMO2)');
        const host = document.createElement('div');
        render(shield('verified', 'pq'), host);
        const svg = host.querySelector('svg')!;
        expect(svg.getAttribute('data-fill')).toBe('pq');
        // The second edge: the outer shield and the solid one inside it.
        expect(svg.querySelectorAll('path[fill="currentColor"]')).toHaveLength(1);
        expect(svg.querySelector('g[transform]')).not.toBeNull();
    });

    it('say why a PQ-OMEMO2 send stops, and never that it went classical', () => {
        const on = { known: true, enabled: true, explicit: true, peerSupports: 'yes', reason: 'explicit', profiles: ['pq'], legacyJids: [] };
        expect(encryptionTitle(on)).toBe('Encrypted with PQ-OMEMO2');
        expect(encryptionReason(on, 'Lena')).toBe('Messages to Lena are end-to-end encrypted with PQ-OMEMO2.');
        const missing = { ...on, profiles: [], pqMissing: ['mira@example.org'] };
        expect(encryptionTitle(missing)).toBe('Encrypted with PQ-OMEMO2');
        expect(encryptionReason(missing, 'Mira')).toBe("Mira's app must be updated for PQ-OMEMO2. Nothing is sent until then.");
        expect(encryptionReason({ ...missing, pqChanged: ['mira@example.org'] }, 'Mira')).toBe("Mira's post-quantum identity changed. Verify it again to send.");
        // Off is off, whatever the mode.
        expect(encryptionTitle({ ...on, enabled: false, reason: 'off_by_user' })).toBe('Not encrypted');
        expect(failReasonText('pq_no_device')).toBe('Not sent: their app must be updated for PQ-OMEMO2');
        expect(failReasonText('pq_identity_changed')).toBe('Not sent: their post-quantum identity changed');
        expect(failReasonText('mode_unsupported')).toBe("Not sent: this app doesn't know the chat's encryption mode");
        expect(unreachableReason('pq_missing')).toBe('their app must be updated for PQ-OMEMO2');
        expect(unreachableReason('pq_identity_changed')).toBe('their post-quantum identity changed: verify it again');
    });

    it('asks for a review of a device whose post-quantum identity changed', () => {
        const d: OmemoDevice = { device: 1, trust: 'trusted', fingerprint: KEY, active: true, label: '', profiles: ['pq'], lastActive: 0, verified: true, newFingerprint: '' };
        expect(needsReview(d)).toBe(false);
        expect(needsReview({ ...d, pqPin: 'changed' })).toBe(true);
        expect(needsReview({ ...d, pqPin: 'changed', active: false })).toBe(false);
    });
});

describe('the verification code (§10.1)', () => {
    it('carries omemo-pq-sid and omemo-pq-hfp beside omemo-sid once there is a hybrid fingerprint', () => {
        expect(omemoQrUri('ann@another.im', 42, KEY)).toBe(`xmpp:ann@another.im?omemo-sid-42=${KEY}`);
        expect(omemoQrUri('ann@another.im', 42, KEY, 'nothex')).toBe(`xmpp:ann@another.im?omemo-sid-42=${KEY}`);
        expect(omemoQrUri('ann@another.im', 42, KEY, HFP.toUpperCase())).toBe(
            `xmpp:ann@another.im?omemo-sid-42=${KEY};omemo-pq-sid-42=${'1b'.repeat(32)};omemo-pq-hfp-42=${HFP}`,
        );
    });

    it('reads the PQ-OMEMO2 parameters: the pq key preferred, a hybrid fingerprint only beside a key of its device', () => {
        const qr = parseOmemoQr(`xmpp:Lena@Example.org?omemo-sid-1=aaaa;omemo-pq-sid-1=bbbb;omemo-pq-hfp-1=${HFP};omemo-pq-hfp-2=${HFP};omemo-pq-sid-3=cccc;omemo-pq-hfp-4=short`)!;
        expect(qr.jid).toBe('lena@example.org');
        expect([...qr.keys]).toEqual([[1, 'aaaa']]);
        expect([...qr.pqKeys]).toEqual([
            [1, 'bbbb'],
            [3, 'cccc'],
        ]);
        // Device 2 has no key in the code, device 4's is no hybrid fingerprint: both ignored.
        expect([...qr.hybrids]).toEqual([[1, HFP]]);
        expect(codeKey(qr, 1)).toBe('bbbb');
        expect(codeKey(qr, 3)).toBe('cccc');
        expect(codeKey(qr, 9)).toBe('');
        // A code of omemo-pq-sid alone is a code; a hybrid fingerprint alone is not.
        expect(parseOmemoQr('xmpp:lena@example.org?omemo-pq-sid-3=cccc')).not.toBeNull();
        expect(parseOmemoQr(`xmpp:lena@example.org?omemo-pq-hfp-3=${HFP}`)).toBeNull();
        // And a deep link with one is a verify link.
        expect(classify('xmpp:lena@example.org?omemo-pq-sid-3=cccc')).toMatchObject({ kind: 'verify', jid: 'lena@example.org', keys: 1 });
    });

    it('leaves a device with a hybrid fingerprint to libtacky, and trusts a pq-only key by its type-byte-less hex', () => {
        const set: Array<[number, TrustChoice]> = [];
        const d = {
            rows: [
                { device: 1, trust: 'undecided', fingerprint: KEY, active: true, label: '' },
                { device: 2, trust: 'undecided', fingerprint: '05' + '2c'.repeat(32), active: true, label: '' },
            ],
            setTrust: (device: number, trust: TrustChoice) => set.push([device, trust]),
        } as unknown as OmemoDevices;
        const code = `xmpp:lena@example.org?omemo-sid-1=${KEY};omemo-pq-sid-1=${keyHex(KEY)};omemo-pq-hfp-1=${HFP};omemo-pq-sid-2=${'2c'.repeat(32)}`;
        expect(verifyScanned(d, 'lena@example.org', code)).toBe(1);
        expect(set).toEqual([[2, 'trusted']]);
    });
});

describe('PQ-OMEMO2 against the mock backend', () => {
    it('verifies a pinned key, re-pins a changed one only by its new hybrid fingerprint, and refuses anything else', async () => {
        const r = await rig();
        const d = omemoDevices(r.store, r.acc, MOCK_PQ_PEER);
        await until(() => d.rows.length === 2);
        const [phone, tablet] = d.rows as [OmemoDevice, OmemoDevice];
        expect([phone.pqPin, phone.pqFingerprint, tablet.pqPin, tablet.pqNewFingerprint]).toEqual(['pinned', MOCK_PQ_PHONE_HFP, 'changed', MOCK_PQ_TABLET_NEW_HFP]);
        const code = (row: OmemoDevice, hfp: string) => `xmpp:${MOCK_PQ_PEER}?omemo-sid-${row.device}=${row.fingerprint};omemo-pq-sid-${row.device}=${keyHex(row.fingerprint)};omemo-pq-hfp-${row.device}=${hfp}`;
        // The wrong hybrid fingerprint: nothing verified, nothing pinned.
        expect(await verifyHybrids(r.store, r.acc, MOCK_PQ_PEER, code(tablet, HFP))).toEqual({ verified: 0, mismatched: 1 });
        expect(d.rows[1]!.pqPin).toBe('changed');
        // Someone else's code is nobody's business here.
        expect(await verifyHybrids(r.store, r.acc, MOCK_PQ_PEER, code(tablet, MOCK_PQ_TABLET_NEW_HFP).replace(MOCK_PQ_PEER, 'mira@example.org'))).toEqual({ verified: 0, mismatched: 0 });
        expect(await verifyHybrids(r.store, r.acc, MOCK_PQ_PEER, code(tablet, MOCK_PQ_TABLET_NEW_HFP))).toEqual({ verified: 1, mismatched: 0 });
        expect(await verifyHybrids(r.store, r.acc, MOCK_PQ_PEER, code(phone, MOCK_PQ_PHONE_HFP))).toEqual({ verified: 1, mismatched: 0 });
        await until(() => d.rows.every((x) => x.pqVerified));
        expect(d.rows.map((x) => [x.pqPin, x.pqVerified, x.trust, x.verified])).toEqual([
            ['pinned', true, 'trusted', true],
            ['pinned', true, 'trusted', true],
        ]);
        expect(d.rows[1]!.pqFingerprint).toBe(MOCK_PQ_TABLET_NEW_HFP);
        // A libtacky that cannot be asked verifies nothing.
        r.answer('omemo', 'verify_hybrid', () => {
            throw new Error('{OMEMO NOT_READY}');
        });
        expect(await verifyHybrids(r.store, r.acc, MOCK_PQ_PEER, code(phone, MOCK_PQ_PHONE_HFP))).toEqual({ verified: 0, mismatched: 1 });
        await r.stop();
    });

    it("shows the hybrid fingerprint, the changed identity with a way to scan, and an outdated app's line", async () => {
        const r = await rig();
        const d = omemoDevices(r.store, r.acc, MOCK_PQ_PEER);
        await until(() => d.rows.length === 2);
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = r.store;
        el.acc = r.acc;
        el.jid = MOCK_PQ_PEER;
        document.body.appendChild(el);
        await until(() => !!el.shadowRoot?.querySelector('.device'));
        await el.updateComplete;
        const root = el.shadowRoot!;
        const phone = root.querySelector('[data-device="2210001"]')!;
        expect(phone.querySelector('.mode')!.textContent).toContain('PQ-OMEMO2');
        expect(phone.querySelector('.pq-key .pq-caption')!.textContent).toBe('Post-quantum fingerprint');
        expect(phone.querySelector<HTMLElement & { value: string }>('.pq-key aim-fingerprint')!.value).toBe(MOCK_PQ_PHONE_HFP);
        const tablet = root.querySelector('[data-device="2210002"]')!;
        expect(tablet.querySelector('.pq-changed .new-key-text')!.textContent).toBe('Post-quantum identity changed. Verify again.');
        const opened: Array<[string, unknown]> = [];
        r.store.ui.open = ((kind: string, props: unknown) => void opened.push([kind, props])) as typeof r.store.ui.open;
        tablet.querySelector<HTMLButtonElement>('.scan-pq')!.click();
        expect(opened).toEqual([['verify-keys', { acc: r.acc, jid: MOCK_PQ_PEER }]]);
        // An outdated app, and a verified pin.
        r.answer('omemo', 'trust_list', () => [
            { device: 7, active: true, trust: 'undecided', fingerprint: KEY, profiles: ['pq'], pq_outdated: true },
            { device: 8, active: true, trust: 'trusted', verified: true, fingerprint: KEY, profiles: ['pq'], pq_fingerprint: HFP, pq_pin: 'pinned', pq_verified: true },
            { device: 9, active: true, trust: 'undecided', fingerprint: KEY, profiles: ['pq'], pq_refused: 'invalid' },
        ]);
        d.refresh();
        await until(() => !!root.querySelector('.pq-outdated'));
        await el.updateComplete;
        expect(root.querySelector('[data-device="7"] .pq-outdated')!.textContent).toBe('Their app must be updated for PQ-OMEMO2.');
        expect(root.querySelector('[data-device="8"] .pq-verified')!.textContent).toBe('verified');
        expect(root.querySelector('[data-device="9"] .pq-invalid')!.textContent).toBe("Its post-quantum keys don't verify.");
        await r.stop();
    });

    it("shows this device's hybrid fingerprint on the account's own key list", async () => {
        const r = await rig();
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = r.store;
        el.acc = r.acc;
        el.jid = r.acc;
        el.own = true;
        document.body.appendChild(el);
        await until(() => !!el.shadowRoot?.querySelector('.this-device-pq'));
        const fp = el.shadowRoot!.querySelector('.this-device-pq') as HTMLElement & { value: string; heading: string };
        expect([fp.value, fp.heading]).toEqual([MOCK_OWN_HFP, 'Post-quantum fingerprint']);
        await r.stop();
    });

    it("our code carries this device's hybrid fingerprint, and a pasted one with a wrong post-quantum key verifies nothing", async () => {
        const r = await rig();
        const d = omemoDevices(r.store, r.acc, MOCK_PQ_PEER);
        await until(() => d.rows.length === 2);
        const el = document.createElement('aim-verify-keys') as AimVerifyKeys;
        el.store = r.store;
        el.acc = r.acc;
        el.jid = MOCK_PQ_PEER;
        document.body.appendChild(el);
        const root = el.shadowRoot!;
        await until(() => String((root.querySelector('aim-qr-code') as unknown as { value?: string } | null)?.value ?? '').includes('omemo-pq-hfp-'));
        const mine = String((root.querySelector('aim-qr-code') as unknown as { value: string }).value);
        expect(mine).toContain(`omemo-pq-hfp-4242=${MOCK_OWN_HFP}`);
        expect(mine).toContain('omemo-pq-sid-4242=');
        const paste = async (code: string) => {
            const input = root.querySelector<HTMLInputElement>('form.paste input')!;
            input.value = code;
            root.querySelector('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await until(() => !!root.querySelector('.result'));
            await el.updateComplete;
            return root.querySelector('.result')!;
        };
        const tablet = d.rows[1]!;
        const code = (hfp: string) => `xmpp:${MOCK_PQ_PEER}?omemo-sid-${tablet.device}=${tablet.fingerprint};omemo-pq-hfp-${tablet.device}=${hfp}`;
        const bad = await paste(code(HFP));
        await until(() => bad.textContent !== '');
        expect([bad.textContent, bad.classList.contains('bad')]).toEqual(["The post-quantum key doesn't match. Nothing was verified.", true]);
        const good = await paste(code(MOCK_PQ_TABLET_NEW_HFP));
        await until(() => good.textContent === '1 key verified');
        expect(good.textContent).toBe('1 key verified');
        await r.stop();
    });

    it('sets the chat to PQ-OMEMO2 by the switch, hides modern-only meanwhile, and leaves it only once the user says so', async () => {
        const r = await rig();
        // Connected first: a connect forgets the modes read before it.
        await until(() => accountsState(r.store).connState(r.acc) === 'connected');
        const chats = omemoChats(r.store);
        chats.mode(r.acc, MOCK_PQ_PEER);
        chats.pqBuilt();
        await until(() => chats.mode(r.acc, MOCK_PQ_PEER) !== null && chats.pqBuilt());
        const host = document.createElement('div');
        const draw = () => render(modernOnlyRow(r.store, r.acc, MOCK_PQ_PEER, false), host);
        draw();
        expect(host.querySelector('.switch.pq-only')).not.toBeNull();
        expect(host.querySelector('.switch.modern-only')).not.toBeNull();
        expect(host.textContent).toContain('PQ-OMEMO2 only. Their app must support it.');
        await setPq(r.store, r.acc, MOCK_PQ_PEER, true);
        expect(chats.mode(r.acc, MOCK_PQ_PEER)).toBe('pq');
        await expect(r.store.api.omemoMode(r.acc, MOCK_PQ_PEER)).resolves.toBe('pq');
        draw();
        expect(host.querySelector('.switch.modern-only')).toBeNull();
        expect(host.querySelector('.switch.pq-only')!.getAttribute('aria-checked')).toBe('true');
        // Lena speaks it: the state says the send goes under it.
        await until(() => chats.get(r.acc, MOCK_PQ_PEER).profiles.includes('pq'));
        // Off is asked: a no keeps it.
        r.store.ui.confirm = async () => false;
        await setPq(r.store, r.acc, MOCK_PQ_PEER, false);
        expect(chats.mode(r.acc, MOCK_PQ_PEER)).toBe('pq');
        r.store.ui.confirm = async () => true;
        await setPq(r.store, r.acc, MOCK_PQ_PEER, false);
        expect(chats.mode(r.acc, MOCK_PQ_PEER)).toBe('auto');
        // Someone whose app lacks it: the state names them, nothing goes out classical.
        await setPq(r.store, r.acc, 'mira@example.org', true);
        await until(() => (chats.get(r.acc, 'mira@example.org').pqMissing ?? []).length > 0);
        const st = chats.get(r.acc, 'mira@example.org');
        expect([st.profiles, st.pqMissing]).toEqual([[], ['mira@example.org']]);
        // The keys fetched ahead for both chats go out before the backend stops.
        const prepared = (jid: string) => r.sent.some((x) => x.n === 'prepare_chat' && x.a.jid === jid);
        await until(() => prepared(MOCK_PQ_PEER) && prepared('mira@example.org'));
        await r.stop();
    });

    it('offers no switch where the build lacks PQ-OMEMO2, but keeps it for a chat already on it', async () => {
        const r = await rig();
        await until(() => accountsState(r.store).connState(r.acc) === 'connected');
        r.answer('library', 'version', () => ({ version: '1.4.0', known: [], protocols: ['omemo'], omemo_pq: false }));
        const chats = omemoChats(r.store);
        chats.pqBuilt();
        chats.mode(r.acc, MOCK_PQ_PEER);
        await until(() => chats.mode(r.acc, MOCK_PQ_PEER) !== null && r.sent.some((x) => x.n === 'version'));
        await new Promise((ok) => setTimeout(ok, 20));
        expect(chats.pqBuilt()).toBe(false);
        const host = document.createElement('div');
        render(modernOnlyRow(r.store, r.acc, MOCK_PQ_PEER, false), host);
        expect(host.querySelector('.switch.pq-only')).toBeNull();
        expect(host.querySelector('.switch.modern-only')).not.toBeNull();
        await chats.setMode(r.acc, MOCK_PQ_PEER, 'pq');
        render(modernOnlyRow(r.store, r.acc, MOCK_PQ_PEER, false), host);
        expect(host.querySelector('.switch.pq-only')!.getAttribute('aria-checked')).toBe('true');
        await r.stop();
    });
});

describe('PQ-OMEMO2 refusals told once', () => {
    it("toast a changed identity, an outdated sender and a bad signature once per contact, and nothing else", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const toasts: string[] = [];
        store.ui.toast = (text: string) => void toasts.push(text);
        const off = installPqNotices(store);
        const acc = 'ann@another.im';
        transport.event('omemo', 'PqIdentityChanged', { acc, jid: 'lena@example.org', device: 7 });
        transport.event('omemo', 'PqIdentityChanged', { acc, jid: 'lena@example.org', device: 7 });
        transport.event('omemo', 'DecryptFailed', { acc, jid: 'mira@example.org', reason: 'outdated' });
        transport.event('omemo', 'DecryptFailed', { acc, jid: 'mira@example.org', reason: 'outdated' });
        transport.event('omemo', 'DecryptFailed', { acc, jid: 'mira@example.org', reason: 'pq_auth' });
        transport.event('omemo', 'DecryptFailed', { acc, jid: 'mira@example.org', reason: 'pq_identity' });
        transport.event('omemo', 'DecryptFailed', { acc, jid: 'mira@example.org', reason: 'crypto' });
        transport.event('omemo', 'DecryptFailed', { acc, reason: 'outdated' });
        await flush();
        expect(toasts).toEqual([
            "lena@example.org's post-quantum identity changed. Verify it again.",
            "mira@example.org's app must be updated for PQ-OMEMO2.",
            'A message from mira@example.org was refused: its post-quantum signature is wrong.',
        ]);
        off();
        transport.event('omemo', 'PqIdentityChanged', { acc, jid: 'reed@example.net', device: 1 });
        await flush();
        expect(toasts).toHaveLength(3);
    });
});
