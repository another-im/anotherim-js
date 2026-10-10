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

describe('<aim-composer> padlock', () => {
    it('labels the padlock with the version, names who is still on 0.3 in a mixed chat, and labels nothing while off', async () => {
        const el = await mount(document.createElement('aim-composer'));
        const lock = async (l: typeof el.lock) => {
            el.lock = l;
            await el.updateComplete;
            const b = el.shadowRoot!.querySelector<HTMLButtonElement>('.lock')!;
            return [b.querySelector('.lock-label')?.textContent ?? null, b.title, b.querySelector('.sr-only')?.textContent];
        };
        expect(await lock({ on: true, version: 'OMEMO 2' })).toEqual([
            'OMEMO 2',
            'Encrypted with OMEMO 2; tap for encryption information',
            'Encrypted with OMEMO 2; tap for encryption information',
        ]);
        expect((await lock({ on: true, version: 'OMEMO 0.3' }))[0]).toBe('OMEMO 0.3');
        expect(await lock({ on: true, version: 'OMEMO 2 + 0.3', legacy: ['Reed', 'Mira'] })).toEqual([
            'OMEMO 2 + 0.3',
            'Encrypted with OMEMO 2 + 0.3. Still on OMEMO 0.3: Reed, Mira. Tap for encryption information',
            'Encrypted with OMEMO 2 + 0.3. Still on OMEMO 0.3: Reed, Mira. Tap for encryption information',
        ]);
        expect((await lock({ on: true }))[0]).toBeNull();
        expect(await lock({ on: false, version: 'OMEMO 2' })).toEqual([
            null,
            'Not encrypted; tap for encryption information',
            'Not encrypted; tap for encryption information',
        ]);
        el.remove();
    });
});

describe('<aim-message-row> OMEMO version mark', () => {
    it('puts a small 2 on an OMEMO 2 row\'s mark, none on 0.3 or an unknown version, and the version in the title', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const mark = async (over: Partial<Message>, trust = '') => {
            el.message = row({ encryption: 'omemo', ...over });
            el.senderTrust = trust;
            await el.updateComplete;
            const m = el.shadowRoot!.querySelector<HTMLElement>('.meta .omemo')!;
            return [m.querySelector('.omemo-v2')?.textContent ?? null, m.title];
        };
        expect(await mark({ omemo_profiles: ['v2'] })).toEqual(['2', 'Encrypted with OMEMO (OMEMO 2)']);
        expect(await mark({ omemo_profiles: ['v2', 'legacy'], is_outgoing: true })).toEqual(['2', 'Encrypted with OMEMO (OMEMO 2 + 0.3)']);
        expect(await mark({ omemo_profiles: ['legacy'] })).toEqual([null, 'Encrypted with OMEMO (OMEMO 0.3)']);
        expect(await mark({})).toEqual([null, 'Encrypted with OMEMO']);
        expect(await mark({ omemo_profiles: ['v2'], sender_fp: '05ab' }, 'verified')).toEqual([
            '2',
            'Encrypted with OMEMO, with a key you verified (OMEMO 2)',
        ]);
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
            el.timestamp = 7;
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

describe('<aim-encryption-info> version line', () => {
    it('says the version a send would use and, when mixed, who is still on 0.3', async () => {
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
        expect(root.querySelector('.why.version')?.textContent?.trim()).toBe('Version: OMEMO 2 + 0.3');
        expect(root.querySelector('.why.legacy')?.textContent?.trim()).toBe(`Still on OMEMO 0.3: ${PEER}`);
        el.remove();
    });
});
