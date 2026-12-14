// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { chatStateFrom } from '../src/state/omemo-chat.js';
import { Store } from '../src/state/store.js';
import { omemoVersionLabel } from '../src/views/omemo-version.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/encryption-info.js';
import '../src/views/sheets/message-xml.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimMessageXml } from '../src/views/sheets/message-xml.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PEER = 'reed@example.net';

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

describe('omemoVersionLabel', () => {
    it('says OMEMO 2, OMEMO 0.3 or OMEMO 2 + 0.3, and nothing when no version is known', () => {
        expect(omemoVersionLabel(['v2'])).toBe('OMEMO 2');
        expect(omemoVersionLabel(['legacy'])).toBe('OMEMO 0.3');
        expect(omemoVersionLabel(['v2', 'legacy'])).toBe('OMEMO 2 + 0.3');
        expect(omemoVersionLabel(['legacy', 'v2'])).toBe('OMEMO 2 + 0.3');
        expect(omemoVersionLabel([])).toBe('');
        expect(omemoVersionLabel(undefined)).toBe('');
    });
});

describe('chatStateFrom', () => {
    it('takes the versions and who is still on 0.3, and none from an older backend', () => {
        const s = chatStateFrom({ jid: PEER, enabled: true, profiles: ['v2', 'legacy'], legacy_jids: [PEER] });
        expect([s.profiles, s.legacyJids]).toEqual([['v2', 'legacy'], [PEER]]);
        const old = chatStateFrom({ jid: PEER, enabled: true });
        expect([old.profiles, old.legacyJids]).toEqual([[], []]);
    });
});

describe('<aim-message-row> OMEMO version mark', () => {
    it('fills the shield by the version -- solid OMEMO 2 (alone or with 0.3), outline 0.3 alone -- and says it in the title', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const mark = async (over: Partial<Message>, trust = '') => {
            el.message = row({ encryption: 'omemo', ...over });
            el.senderTrust = trust;
            await el.updateComplete;
            const m = el.shadowRoot!.querySelector<HTMLElement>('.meta .omemo')!;
            expect(m.querySelector('sup, .omemo-v2')).toBeNull();
            expect(m.textContent!.trim()).toBe('');
            return [m.querySelector('svg.shield')!.getAttribute('data-fill'), m.getAttribute('aria-label')];
        };
        expect(await mark({ omemo_profiles: ['v2'] })).toEqual(['solid', 'Trusted without checking (OMEMO 2)']);
        expect(await mark({ omemo_profiles: ['v2', 'legacy'], is_outgoing: true })).toEqual(['solid', 'Their devices · Trusted without checking (OMEMO 2)']);
        expect(await mark({ omemo_profiles: ['legacy'] })).toEqual(['outline', 'Trusted without checking (legacy OMEMO)']);
        expect(await mark({})).toEqual(['solid', 'Trusted without checking']);
        expect(await mark({ omemo_profiles: ['v2'], sender_fp: '05ab' }, 'verified')).toEqual(['solid', 'Verified (OMEMO 2)']);
        // Not OMEMO: no mark at all.
        el.message = row({ omemo_profiles: [] });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.meta .omemo')).toBeNull();
        el.remove();
    });
});

describe('the message details', () => {
    it('say the exact version above the stored XML, and nothing of it when none is known', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const sheet = async (version: string) => {
            const el = document.createElement('aim-message-xml') as AimMessageXml;
            el.store = store;
            el.acc = ACC;
            el.chat = PEER;
            el.messageKey = '@7';
            el.version = version;
            await mount(el);
            transport.answer('message', 'raw_xml', '<message/>');
            await flush();
            await el.updateComplete;
            const text = el.shadowRoot!.querySelector('.version')?.textContent?.trim() ?? null;
            el.remove();
            return text;
        };
        expect(await sheet('OMEMO 2 + 0.3')).toBe('Encrypted with OMEMO 2 + 0.3');
        expect(await sheet('')).toBeNull();
    });
});

describe('<aim-encryption-info> without a version line', () => {
    // The user, 2026-11-01: the OMEMO keys window says no version and offers
    // no per-chat versions; the profile becomes the account's.
    it('says neither the version a send would use nor who is still on 0.3, and offers no versions', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        el.store = store;
        el.acc = ACC;
        el.jid = PEER;
        await mount(el);
        transport.answer('omemo', 'chat_state', {
            jid: PEER,
            enabled: true,
            explicit: false,
            peer_supports: 'yes',
            reason: 'default',
            profiles: ['v2', 'legacy'],
            legacy_jids: [PEER],
        });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        // Encrypted: no state card at all (the owner, 2026-12-14).
        expect(root.querySelector('.status')).toBeNull();
        expect(root.querySelector('.why.version, .why.legacy, [data-group=omemo-mode]')).toBeNull();
        // Read for the modern-only switch alone (2026-12-14), never set from here.
        expect(transport.calls('omemo', 'set_mode')).toEqual([]);
        el.remove();
    });
});
