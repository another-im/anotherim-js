// @vitest-environment happy-dom
import { mockId } from '../src/protocol/mock/ids.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { messageBody, messageCall, type Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS, HISTORY, TELEGRAM_PEER, attachment } from '../src/protocol/mock/fixtures.js';
import { noticeFor } from '../src/state/calls.js';
import { drafts } from '../src/state/drafts.js';
import { accountsState } from '../src/state/accounts.js';
import { mentionAsks } from '../src/state/mentions.js';
import { exportStamp, selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { details } from '../src/state/details.js';
import { roomHeadcount } from '../src/state/room-headcount.js';
import { authors } from '../src/state/authors.js';
import { counter } from '../src/views/chat-search-bar.js';
import { chatSearch } from '../src/state/chat-search.js';
import { markup, runs } from '../src/views/markup.js';
import { menuItems } from '../src/views/menus.js';
import { chooseWallpaperImage, clearWallpaperImage, setWallpaperKind } from '../src/state/wallpaper.js';
import { setTileRenderer } from '../src/state/wallpaper-tile.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { resetKeyboard, watchKeyboard } from '../src/views/soft-keyboard.js';
import { formatXml } from '../src/views/sheets/message-xml.js';
import { chatTrust, outgoingTrust } from '../src/views/shield.js';
import type { OmemoDevice } from '../src/state/omemo.js';
import { ownVerify } from '../src/state/own-verify.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import { AimMessageRow, failReasonText } from '../src/views/message-row.js';
import '../src/views/composer.js';
import '../src/views/overlays.js';
import { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimCallLogRow } from '../src/views/call-log-row.js';
import { WAIT } from './timing.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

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

describe('markup', () => {
    it('counts mark offsets in code points, so an emoji ahead does not shift them', () => {
        const body = '\u{1f986} a bold move';
        const out = runs(body, [{ offset: 4, length: 4 }]);
        expect(out).toEqual([
            { text: '\u{1f986} a ', marked: false },
            { text: 'bold', marked: true },
            { text: ' move', marked: false },
        ]);
    });

    it('washes marks that touch or overlap as one run, and clamps one past the end', () => {
        expect(
            runs('abcdef', [
                { offset: 0, length: 4 },
                { offset: 2, length: 4 },
            ]),
        ).toEqual([{ text: 'abcdef', marked: true }]);
        expect(runs('abcdef', [{ offset: 4, length: 99 }])).toEqual([
            { text: 'abcd', marked: false },
            { text: 'ef', marked: true },
        ]);
    });

    it('hands the body back as a plain string when nothing is marked', () => {
        expect(markup('*bold* words')).toBe('*bold* words');
        expect(markup('*bold* words', [{ offset: 2, length: 0 }])).toBe('*bold* words');
    });
});

describe('formatXml', () => {
    it('lays a stanza out one element a line, keeping a text-only element on one', () => {
        expect(formatXml('<message xmlns="jabber:client"><body>hi &amp; bye</body><x:y xmlns:x="u"/></message>')).toBe(
            '<message xmlns="jabber:client">\n  <body>hi &amp; bye</body>\n  <x:y xmlns:x="u"/>\n</message>',
        );
    });

    it('hands back what is not well formed as it was', () => {
        expect(formatXml('<a><b></a>')).toBe('<a><b></a>');
        expect(formatXml('')).toBe('');
    });
});

describe('<aim-message-row> for the chat page', () => {
    it('says why a send failed under the bubble, with a Retry that asks for the row', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({
            timestamp: 12,
            is_outgoing: true,
            server_status: 'failed',
            fail_reason: 'encrypt',
            error: 'No OMEMO keys for two of their devices',
            encryption: 'omemo',
        });
        await el.updateComplete;
        const line = el.shadowRoot!.querySelector('.failed-line');
        expect(line?.querySelector('.why')?.textContent).toBe('No OMEMO keys for two of their devices');
        const asked: string[] = [];
        el.addEventListener('retry-message', (e) => asked.push((e as CustomEvent<{ key: string }>).detail.key));
        (line!.querySelector('.retry-send') as HTMLButtonElement).click();
        expect(asked).toEqual(['@12']);
    });

    it('marks an OMEMO message with a 16px shield whose mark is the trust: check verified, ! unchecked, x refused', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['v2'] });
        const mark = async (trust: string) => {
            el.senderTrust = trust;
            await el.updateComplete;
            const m = el.shadowRoot!.querySelector<HTMLElement>('.meta .omemo')!;
            const sh = m.querySelector('svg.shield')!;
            expect(sh.getAttribute('width')).toBe('16');
            expect(m.querySelector('svg[data-icon=lock]')).toBeNull();
            return [sh.getAttribute('data-trust'), m.getAttribute('aria-label')];
        };
        // No device named: the line starts at the trust (the user, 2026-10-25: "'another.im (Js) · Verified (OMEMO 2)'").
        expect(await mark('verified')).toEqual(['verified', 'Verified (OMEMO 2)']);
        // A key the user trusted without verifying it: the check, never the "!" (the user, 2026-10-25).
        expect(await mark('trusted')).toEqual(['trusted', 'Trusted, not verified (OMEMO 2)']);
        expect(await mark('undecided')).toEqual(['unchecked', 'Undecided (OMEMO 2)']);
        expect(await mark('untrusted')).toEqual(['refused', 'Refused (OMEMO 2)']);
        expect(await mark('compromised')).toEqual(['refused', 'Compromised (OMEMO 2)']);
        expect(await mark('')).toEqual(['unchecked', 'Trusted without checking (OMEMO 2)']);
        // Verified in the accent, refused in the negative; trusted and unchecked plain, in the colour they sit in.
        const css = (customElements.get('aim-message-row') as unknown as { styles: Array<{ cssText: string }> }).styles
            .map((x) => x.cssText)
            .join('\n');
        expect(css).toMatch(/\.shield--verified\s*\{\s*color:\s*var\(--accent\)/);
        expect(css).not.toMatch(/\.shield--unchecked\s*\{/);
        expect(css).not.toMatch(/\.shield--trusted\s*\{/);
        expect(css).toMatch(/\.shield--refused\s*\{\s*color:\s*var\(--negative\)/);
    });

    // The user, 2026-10-25: "'dual envelope mode' icon now makes no sense because it is shown only in our messages?"
    it('draws our row that went in both versions as OMEMO 2, solid, with no half-filled shield', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ encryption: 'omemo', is_outgoing: true, omemo_profiles: ['v2', 'legacy'] });
        await el.updateComplete;
        const sh = el.shadowRoot!.querySelector('.meta .omemo svg.shield')!;
        expect(sh.getAttribute('data-fill')).toBe('solid');
        expect(sh.querySelector('clipPath')).toBeNull();
        expect(el.shadowRoot!.querySelector<HTMLElement>('.meta .omemo')!.getAttribute('aria-label')).toBe('Their devices · Trusted without checking (OMEMO 2)');
    });

    // The user, 2026-10-25: "by left clicking -- show in same popup as now - fingerprint and other information, for any
    // trust level", then "when clicking to omemo shield in chat bubble - the popup does not close itself; let it be
    // our app styled popup": the click asks for the same menu as the right click, with no native tooltip left.
    it("asks for the shield's menu on a click, a refused key's too, with the key and the version under its line", async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 5, encryption: 'omemo', sender_fp: '05ab', untrusted_sender: true, omemo_profiles: ['v2'] });
        el.senderDevice = 'Reed phone';
        el.senderTrust = 'untrusted';
        await el.updateComplete;
        const m = el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo.untrusted-sender')!;
        expect(m.querySelector('svg.shield')!.getAttribute('data-trust')).toBe('refused');
        expect(m.getAttribute('aria-label')).toBe('Reed phone · Refused (OMEMO 2)');
        expect(m.hasAttribute('title')).toBe(false);
        const asked: Array<{ title: string; subtitle?: string; trustable: boolean; x: number; y: number }> = [];
        const opened: number[] = [];
        el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
        el.addEventListener('open-encryption', (e) => opened.push((e as CustomEvent<{ ts: number }>).detail.ts));
        m.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 12, clientY: 34 }));
        expect(asked).toEqual([{ key: '@5', outgoing: false, fingerprint: '05ab', title: 'Reed phone · Refused (OMEMO 2)', subtitle: '05ab · OMEMO 2', trustable: false, x: 12, y: 34 }]);
        expect(opened).toEqual([]);
        // A key trusted without verifying it: the same, still decidable (to verify it, or refuse it).
        el.message = row({ timestamp: 5, encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['legacy'] });
        el.senderTrust = 'trusted';
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(asked.at(-1)).toMatchObject({ title: 'Reed phone · Trusted, not verified (legacy OMEMO)', subtitle: '05ab · OMEMO 0.3', trustable: true });
        // From the keyboard (no pointer place), under the button.
        const r = el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.getBoundingClientRect();
        expect(asked.at(-1)).toMatchObject({ x: r.left, y: r.bottom });
        // Our own row tells too: the device it was sent from, never decidable.
        el.message = row({ timestamp: 6, encryption: 'omemo', is_outgoing: true, omemo_profiles: ['v2'] });
        el.senderDevice = 'Ann laptop';
        el.senderTrust = 'verified';
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(asked.at(-1)).toMatchObject({ key: '@6', outgoing: true, title: 'Their devices · Verified (OMEMO 2)', subtitle: 'Sent from: Ann laptop · OMEMO 2', trustable: false });
        // Our own row a device no one decided about went to: the "!", and the line names that device.
        el.senderTrust = 'undecided';
        el.weakDevices = 'another.im (Qt) (you)';
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(el.shadowRoot!.querySelector('.meta button.omemo svg.shield')!.getAttribute('data-trust')).toBe('unchecked');
        expect(asked.at(-1)).toMatchObject({ key: '@6', outgoing: true, title: 'another.im (Qt) (you) · Undecided (OMEMO 2)', trustable: false });
        // Trusted by the user: the plain check, and the names go.
        el.senderTrust = 'trusted';
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(el.shadowRoot!.querySelector('.meta button.omemo svg.shield')!.getAttribute('data-trust')).toBe('trusted');
        expect(asked.at(-1)).toMatchObject({ title: 'Their devices · Trusted, not verified (OMEMO 2)' });
    });

    // The user, 2026-10-25: "by right clicking or tapping on shield we can set trust level in popup (trust/untrust and only for blindtrusted)".
    it('asks for the trust menu on a right click of the shield, not the message menu; trustable only for a key neither verified nor refused', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 7, encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['v2'] });
        el.senderDevice = 'Reed phone';
        const asked: Array<{ fingerprint: string; title: string; trustable: boolean }> = [];
        const menus: string[] = [];
        el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
        el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent<{ key: string }>).detail.key));
        const right = async (trust: string) => {
            el.senderTrust = trust;
            await el.updateComplete;
            el.shadowRoot!.querySelector('.meta button.omemo')!.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 20 }),
            );
            return asked.at(-1)!;
        };
        expect(await right('trusted')).toMatchObject({ fingerprint: '05ab', title: 'Reed phone · Trusted, not verified (OMEMO 2)', trustable: true });
        expect((await right('undecided')).trustable).toBe(true);
        expect((await right('verified')).trustable).toBe(false);
        expect((await right('untrusted')).trustable).toBe(false);
        expect(menus).toEqual([]);
        // Our own row has no trust menu: its trust is every device it went to.
        el.message = row({ timestamp: 8, encryption: 'omemo', is_outgoing: true, omemo_profiles: ['v2'] });
        await el.updateComplete;
        const before = asked.length;
        el.shadowRoot!.querySelector('.meta button.omemo')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(asked).toHaveLength(before);
        expect(menus).toEqual([]);
    });

    it('takes a long press on the shield as its trust menu, a tap as the same menu; neither reaches the bubble', async () => {
        vi.useFakeTimers();
        try {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = row({ timestamp: 9, encryption: 'omemo', sender_fp: '05ab', omemo_profiles: ['v2'] });
            el.senderTrust = 'undecided';
            await el.updateComplete;
            const asked: unknown[] = [];
            const bubble: string[] = [];
            el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
            el.addEventListener('message-menu', () => bubble.push('menu'));
            el.addEventListener('message-press', () => bubble.push('press'));
            const b = el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!;
            const finger = (type: string) =>
                b.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, pointerType: 'touch', pointerId: 3, clientX: 30, clientY: 40 }));
            // Held: the trust menu, and the click that ends the press says nothing more.
            finger('pointerdown');
            vi.advanceTimersByTime(600);
            finger('pointerup');
            b.click();
            expect(asked).toHaveLength(1);
            expect(asked[0]).toMatchObject({ fingerprint: '05ab', trustable: true, x: 30, y: 40 });
            // Tapped: the same menu, once more.
            finger('pointerdown');
            vi.advanceTimersByTime(100);
            finger('pointerup');
            b.click();
            expect(asked).toHaveLength(2);
            expect(asked[1]).toMatchObject({ fingerprint: '05ab', trustable: true });
            vi.advanceTimersByTime(1000);
            expect(bubble).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('reddens an incoming bubble from a refused key, with the line that says so; never a trusted one', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const red = async (over: Partial<Message>, trust = '', exposed = false) => {
            el.message = row({ encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ab', ...over });
            el.senderTrust = trust;
            el.exposed = exposed;
            await el.updateComplete;
            const b = el.shadowRoot!.querySelector('.bubble')!;
            return b.classList.contains('bubble--danger') ? (el.shadowRoot!.querySelector('.danger-line')?.textContent?.trim() ?? '?') : '';
        };
        expect(await red({ untrusted_sender: true }, 'untrusted')).toBe('Sent from a key you refused');
        expect(await red({}, 'untrusted')).toBe('Sent from a key you refused');
        // Issue #69: a key that changed is no refusal; red, but saying the key changed.
        expect(await red({}, 'compromised')).toBe('Sent from a device whose key changed');
        expect(await red({ untrusted_sender: true }, 'compromised')).toBe('Sent from a device whose key changed');
        expect(await red({}, 'trusted')).toBe('');
        expect(await red({}, 'verified')).toBe('');
        expect(await red({}, 'undecided')).toBe('');
        // An OMEMO row is never "exposed", whatever the flag.
        expect(await red({}, 'trusted', true)).toBe('');
        expect(await red({ untrusted_sender: true, retracted: true })).toBe('');
        el.remove();
    });

    it("says a device not on the sender's list is not confirmed, whatever its key's trust, and no more than that; a refused key stays refused", async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const asked: Array<{ title: string; subtitle?: string; trustable: boolean; outgoing?: boolean }> = [];
        el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
        el.senderDevice = 'Reed phone';
        const look = async (over: Partial<Message>, trust: string) => {
            el.message = row({ timestamp: 12, encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ab', untrusted_sender: true, untrusted_reason: 'unlisted', ...over });
            el.senderTrust = trust;
            await el.updateComplete;
            const q = (s: string) => el.shadowRoot!.querySelector(s);
            const said = q('.unlisted-line span');
            return {
                line: said ? [...said.childNodes].filter((n) => n.textContent && n.nodeType !== 8).map((n) => n.textContent!.trim()).filter(Boolean) : null,
                red: q('.danger-line')?.textContent?.trim() ?? '',
                label: q('.meta .omemo')?.getAttribute('aria-label') ?? '',
                shield: q('.meta .omemo svg.shield')?.getAttribute('data-trust') ?? '',
            };
        };
        const his = { line: ['Device not confirmed', "It is not on the sender's list of devices."], red: '', label: 'Reed phone · Device not confirmed (OMEMO 2)', shield: 'unchecked' };
        for (const trust of ['', 'undecided', 'trusted', 'verified']) expect(await look({}, trust), trust).toEqual(his);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(asked.at(-1)).toMatchObject({ title: his.label, subtitle: "It is not on the sender's list of devices. · 05ab · OMEMO 2", trustable: false });
        // Our own line, from another device of the account.
        expect(await look({ is_outgoing: true }, 'verified')).toEqual({ ...his, line: ['Device not confirmed', 'It is not on your list of devices.'] });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!.click();
        expect(asked.at(-1)).toMatchObject({ outgoing: false, trustable: false, subtitle: 'It is not on your list of devices. · Sent from: Reed phone · OMEMO 2' });
        // What the user said of the key, or its change, is the graver word.
        expect(await look({}, 'untrusted')).toMatchObject({ line: null, red: 'Sent from a key you refused', shield: 'refused' });
        expect(await look({}, 'compromised')).toMatchObject({ line: null, red: 'Sent from a device whose key changed' });
        expect((await look({ retracted: true }, '')).line).toBeNull();
        // The reason gone, the usual rules; a reason of a later libtacky is none of these words.
        expect(await look({ untrusted_reason: undefined }, 'undecided')).toMatchObject({ line: null, label: 'Reed phone · Undecided (OMEMO 2)' });
        expect((await look({ untrusted_reason: 'other' }, 'undecided')).line).toBeNull();
        el.remove();
    });

    // The user, 2026-10-25: "my contact sends me 2 messages from undecided omemo devices. I set one as 'Trusted' and
    // second device automatically became 'untrusted' in chat. but in encryption list - it is undecided". Once a device
    // of the contact is verified, libtacky flags the others' rows `untrusted_sender` (blind trust no longer takes
    // them); the list still says undecided, and the bubble says so too: no red, no "x", Trust and Refuse offered.
    it('draws a flagged row from an undecided key as undecided, never refused, and follows the list both ways', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 11, encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ab', untrusted_sender: true });
        el.senderDevice = 'Reed phone';
        const asked: Array<{ title: string; trustable: boolean }> = [];
        el.addEventListener('shield-menu', (e) => asked.push((e as CustomEvent).detail));
        const look = async (trust: string) => {
            el.senderTrust = trust;
            await el.updateComplete;
            const b = el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!;
            b.click();
            return {
                red: el.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--danger'),
                line: el.shadowRoot!.querySelector('.danger-line')?.textContent?.trim() ?? '',
                shield: b.querySelector('svg.shield')!.getAttribute('data-trust'),
                marked: b.classList.contains('untrusted-sender'),
                label: b.getAttribute('aria-label'),
                trustable: asked.at(-1)!.trustable,
            };
        };
        const undecided = { red: false, line: '', shield: 'unchecked', marked: false, label: 'Reed phone · Undecided (OMEMO 2)', trustable: true };
        expect(await look('undecided')).toEqual(undecided);
        // The list not in yet: the flag alone is no refusal either.
        expect(await look('')).toEqual(undecided);
        // Refused from the list, then trusted again: the same row, the flag as it was served, turns each time.
        expect(await look('untrusted')).toEqual({
            red: true,
            line: 'Sent from a key you refused',
            shield: 'refused',
            marked: true,
            label: 'Reed phone · Refused (OMEMO 2)',
            trustable: false,
        });
        expect(await look('verified')).toMatchObject({ red: false, shield: 'verified', label: 'Reed phone · Verified (OMEMO 2)', trustable: false });
        expect(await look('undecided')).toEqual(undecided);
        expect(await look('compromised')).toMatchObject({ red: true, line: 'Sent from a device whose key changed', shield: 'refused', label: 'Reed phone · Compromised (OMEMO 2)' });
        el.remove();
    });

    // Issue #69, comment 601 ("also formatting issue"): a red bubble's warning and its time line share the last
    // line, the warning first and the time line after it (at the inline end, smoke "red bubbles"); a bubble with
    // no warning keeps its time line as the bubble's own child.
    it("puts a red bubble's time line after its warning, on one foot line; none for a plain bubble", async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const foot = async (over: Partial<Message>, trust: string, exposed = false) => {
            el.message = row({ encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ab', ...over });
            el.senderTrust = trust;
            el.exposed = exposed;
            await el.updateComplete;
            const f = el.shadowRoot!.querySelector('.bubble > .foot');
            return f ? [...f.children].map((c) => c.className.split(' ')[0]) : el.shadowRoot!.querySelector('.bubble > .meta') ? 'meta' : '?';
        };
        expect(await foot({}, 'compromised')).toEqual(['danger-line', 'meta']);
        expect(await foot({}, 'untrusted')).toEqual(['danger-line', 'meta']);
        expect(await foot({ encryption: '', is_outgoing: true, server_status: '' }, '', true)).toEqual(['danger-line', 'meta']);
        expect(await foot({}, 'trusted')).toBe('meta');
        el.remove();
    });

    it('reddens a row in the clear, ours or theirs, in a chat whose encryption is on', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const red = async (over: Partial<Message>, exposed: boolean) => {
            el.message = row({ ...over });
            el.exposed = exposed;
            await el.updateComplete;
            const b = el.shadowRoot!.querySelector('.bubble')!;
            return b.classList.contains('bubble--danger') ? (el.shadowRoot!.querySelector('.danger-line')?.textContent?.trim() ?? '?') : '';
        };
        expect(await red({ is_outgoing: false }, true)).toBe('Not encrypted');
        expect(await red({ is_outgoing: true, server_status: '' }, true)).toBe('Not encrypted');
        expect(await red({ is_outgoing: true, server_status: '' }, false)).toBe('');
        expect(await red({ is_outgoing: false, retracted: true }, true)).toBe('');
        el.remove();
    });

    it('draws the words for the code when tacky gave none, and no line once the send is through', async () => {
        expect(failReasonText('encrypt')).toBe('Could not encrypt');
        expect(failReasonText('policy-violation')).toBe('The server refused it');
        expect(failReasonText(undefined)).toBe('Not sent');
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 13, is_outgoing: true, server_status: 'failed', fail_reason: 'encrypt' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Could not encrypt');
        // The mark in the meta line says the same, not the bare code.
        expect(el.shadowRoot!.querySelector('span.failed')?.getAttribute('title')).toBe('Could not encrypt');
        el.message = row({ timestamp: 13, is_outgoing: true, server_status: '' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line')).toBeNull();
    });

    it('a send whose keys wait for a decision says so in the reader\'s words, with a way to the keys beside Retry', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 14, is_outgoing: true, server_status: 'failed', fail_reason: 'encrypt', error: 'no usable recipients for kati@another.im: 2 of its devices\' keys await a trust decision (blind trust is off)' });
        await el.updateComplete;
        const line = el.shadowRoot!.querySelector('.failed-line')!;
        expect(line.querySelector('.why')?.textContent).toBe('Not sent: their keys wait for your decision');
        expect([...line.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Show keys', 'Retry']);
        const opened = vi.fn();
        el.addEventListener('open-encryption', opened);
        line.querySelector<HTMLButtonElement>('.keys')!.click();
        expect(opened).toHaveBeenCalledOnce();
    });

    it('says a room private message failed as we are not in the room, not the room\'s words (interop #52)', async () => {
        expect(failReasonText('not-in-room')).toBe('Not sent: you are not in this room');
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 15, is_outgoing: true, server_status: 'failed', fail_reason: 'not-in-room', error: 'You are not allowed to send private messages' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Not sent: you are not in this room');
        expect(el.shadowRoot!.querySelector('.failed-line .retry-send')?.textContent?.trim()).toBe('Retry');
    });

    it('offers Unblock for a send refused as we block the contact, then Retry (PA2 L11)', async () => {
        expect(failReasonText('blocked')).toBe('Not sent: you blocked this contact');
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 14, is_outgoing: true, server_status: 'failed', fail_reason: 'blocked', error: 'not-acceptable' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Not sent: you blocked this contact');
        expect(el.shadowRoot!.querySelector('.failed-line .retry-send')?.textContent?.trim()).toBe('Unblock');
        const asked: string[] = [];
        el.addEventListener('unblock-sender', () => asked.push('unblock'));
        el.addEventListener('retry-message', () => asked.push('retry'));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.failed-line .unblock-send')!.click();
        await el.updateComplete;
        expect(asked).toEqual(['unblock']);
        // Unblocked: Retry can go now.
        expect(el.shadowRoot!.querySelector('.failed-line .unblock-send')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.failed-line .retry-send')!.click();
        expect(asked).toEqual(['unblock', 'retry']);
        // The retry goes out and is refused as blocked again: Unblock again, not a plain "Not sent" (RV18 L2).
        el.message = row({ timestamp: 14, is_outgoing: true, server_status: '' });
        await el.updateComplete;
        el.message = row({ timestamp: 14, is_outgoing: true, server_status: 'failed', fail_reason: 'blocked' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .unblock-send')).not.toBeNull();
        // Another row drawn in the element: its own Unblock again.
        el.message = row({ timestamp: 15, is_outgoing: true, server_status: 'failed', fail_reason: 'blocked' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .unblock-send')).not.toBeNull();
        el.remove();
    });

    it('draws the search marks over the body as sent', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ content: { type: 'text', body: '*say* it loud' } });
        el.marks = [{ offset: 1, length: 3 }];
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.m-match')?.textContent).toBe('say');
        expect(el.shadowRoot!.querySelector('.body')?.textContent).toBe('*say* it loud');
    });

    it('quotes a reply and asks for its target when the quote is tapped', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 9, reply_body: 'the original\nsecond line', reply_author_jid: '' });
        el.replyAuthor = 'You';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quote .who')?.textContent).toBe('You');
        expect(el.shadowRoot!.querySelector('.quote .what')?.textContent).toBe('the original');
        const asked: unknown[] = [];
        el.addEventListener('goto-reply', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.quote')!.click();
        expect(asked).toEqual([{ key: '@9' }]);
    });

    it('says where a forward came from, the date read in seconds', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ forward_author: 'mira@example.org', forward_date: 1_700_000_000 });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.forwarded')?.getAttribute('title')).toMatch(/^Forwarded from mira@example.org, /);
    });

    it('draws the reactions as one small pill on the time line, ours at its start and theirs at its end', async () => {
        // The user, 2026-11-09: smaller, centred with the shield, the time and
        // the ticks, all on one line; ours left, theirs mirrored.
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 5, reactions: { '\u{1f4af}': { reactors: ['a@b'], mine: false } } });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const foot = () => root.querySelector('.bubble > .reaction-foot')!;
        const kids = () => [...foot().children].map((c) => c.className.split(' ')[0]);
        expect(foot()).not.toBeNull();
        expect(foot().previousElementSibling!.classList.contains('body')).toBe(true);
        expect(foot().classList.contains('reaction-foot--theirs')).toBe(true);
        // Theirs: the time line first, the pill at the far end.
        expect(kids()).toEqual(['meta', 'reactions']);
        expect(root.querySelector('.bubble > .meta')).toBeNull();
        const pills = () => [...root.querySelectorAll('.bubble .reaction')].map((b) => [b.querySelector('.emoji')!.textContent, b.querySelector('.count')?.textContent ?? null]);
        // A 1:1: the emoji and no number.
        expect(pills()).toEqual([['\u{1f4af}', null]]);
        // Ours: the pill first, the time line at the end.
        el.message = row({ timestamp: 5, is_outgoing: true, reactions: { '\u{1f44d}': { reactors: ['a@b', 'c@d'], mine: true } } });
        await el.updateComplete;
        expect(foot().classList.contains('reaction-foot--own')).toBe(true);
        expect(kids()).toEqual(['reactions', 'meta']);
        expect(pills()).toEqual([['\u{1f44d}', null]]);
        const mine = root.querySelector('.reaction--mine')!;
        expect(mine.getAttribute('aria-pressed')).toBe('true');
        // No native title: a mouse gets the hover card (reactors-card.test.ts); the label names them.
        expect(mine.hasAttribute('title')).toBe(false);
        expect(mine.getAttribute('aria-label')).toBe('\u{1f44d} a@b, c@d');
        el.message = row({ timestamp: 5, reactions: {} });
        await el.updateComplete;
        expect(root.querySelector('.reaction-foot')).toBeNull();
        expect(root.querySelector('.reactions')).toBeNull();
        expect(root.querySelector('.bubble > .meta')).not.toBeNull();
    });

    it('shows who reacted in a 1:1 as small faces, never a number, and how many in a room, a lone 1 too', async () => {
        // The user, 2026-11-17: a room's chip always counts; a 1:1's never
        // does, its faces (Telegram-style) saying whose it is.
        const el = await mount(document.createElement('aim-message-row'));
        el.avatarAcc = 'me@x';
        el.reactorNames = { 'me@x': 'Me', 'pat@x': 'Pat' };
        el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['pat@x'], mine: false } } });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const pill = () => root.querySelector('.bubble .reaction')!;
        const faces = () => [...pill().querySelectorAll('.faces aim-avatar')].map((a) => [(a as HTMLElement & { jid: string }).jid, (a as HTMLElement & { name: string }).name]);
        // One reactor: the emoji and their face.
        expect(pill().querySelector('.count')).toBeNull();
        expect(faces()).toEqual([['pat@x', 'Pat']]);
        expect(pill().querySelector('.faces')!.getAttribute('aria-hidden')).toBe('true');
        expect(pill().getAttribute('aria-label')).toBe('\u{1f44d} Pat');
        // Both on the same emoji: both faces, ours named as we are, still no number.
        el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['pat@x', 'me@x'], mine: true } } });
        await el.updateComplete;
        expect(pill().querySelector('.count')).toBeNull();
        expect(faces()).toEqual([
            ['pat@x', 'Pat'],
            ['me@x', 'Me'],
        ]);
        expect(pill().classList.contains('reaction--mine')).toBe(true);
        // A room: the count, one reactor included, and no faces.
        el.showNick = true;
        el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['room@conf/Pat'], mine: false } } });
        await el.updateComplete;
        expect(pill().querySelector('.count')?.textContent).toBe('1');
        expect(pill().querySelector('.faces')).toBeNull();
        expect(pill().getAttribute('aria-label')).toBe('\u{1f44d} Pat'); // an occupant by nick
    });

    it('draws the faces in a 1:1 folded pill and its list, the kinds still "+N"', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({
            timestamp: 5,
            reactions: { '\u{1f44d}': { reactors: ['a@b', 'me@x'], mine: true }, '\u{2764}': { reactors: ['a@b'], mine: false } },
        });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const pill = root.querySelector<HTMLButtonElement>('.reaction--folded')!;
        expect(pill.querySelectorAll('.faces aim-avatar').length).toBe(2);
        expect(pill.querySelector('.count')!.textContent).toBe('+1');
        pill.click();
        await el.updateComplete;
        const list = [...root.querySelectorAll('.reactions-pop .reaction')];
        expect(list.map((b) => [b.querySelectorAll('.faces aim-avatar').length, b.querySelector('.count')])).toEqual([
            [2, null],
            [1, null],
        ]);
    });

    it('folds two kinds or more into the most given and "+N", a tap opening the whole list', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.showNick = true;
        el.message = row({
            timestamp: 5,
            reactions: {
                '\u{2764}': { reactors: ['e@f'], mine: false },
                '\u{1f44d}': { reactors: ['a@b', 'c@d'], mine: false },
                '\u{1f62e}': { reactors: ['g@h'], mine: true },
            },
        });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const folded = root.querySelectorAll('.bubble .reaction');
        expect(folded.length).toBe(1);
        const pill = folded[0] as HTMLButtonElement;
        expect(pill.classList.contains('reaction--folded')).toBe(true);
        expect([pill.querySelector('.emoji')!.textContent, pill.querySelector('.count')!.textContent]).toEqual(['\u{1f44d}', '+2']);
        // One of them is ours: the folded pill is filled.
        expect(pill.classList.contains('reaction--mine')).toBe(true);
        // Person by person, no "; " (the user, 2026-11-23).
        expect(pill.getAttribute('aria-label')).toBe('a@b \u{1f44d}, c@d \u{1f44d}, e@f \u{2764}, g@h \u{1f62e}');
        const got: unknown[] = [];
        el.addEventListener('react', (e) => got.push((e as CustomEvent).detail));
        pill.click();
        await el.updateComplete;
        // The tap does not toggle anything: it opens the list.
        expect(got).toEqual([]);
        expect(pill.getAttribute('aria-expanded')).toBe('true');
        const list = () => [...root.querySelectorAll('.reactions-pop .reaction')];
        // Beside an app's column the list stays out from under it: its webview would lie over the buttons.
        document.documentElement.style.setProperty('--app-column', '320px');
        vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(new DOMRect(window.innerWidth - 340, 100, 40, 20));
        pill.click();
        await el.updateComplete;
        pill.click();
        await el.updateComplete;
        const pop = root.querySelector<HTMLElement>('.reactions-pop')!;
        expect(parseFloat(pop.style.left) + parseFloat(pop.style.maxWidth)).toBeLessThanOrEqual(window.innerWidth - 320);
        // At 125 % too, where a length is drawn a quarter longer than it was measured.
        const zoomed = vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 40));
        Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 400 });
        pill.click();
        await el.updateComplete;
        pill.click();
        await el.updateComplete;
        const scaled = root.querySelector<HTMLElement>('.reactions-pop')!;
        expect((parseFloat(scaled.style.left) + parseFloat(scaled.style.maxWidth) + 320) * 1.25).toBeLessThanOrEqual(window.innerWidth + 1);
        zoomed.mockRestore();
        delete (el as unknown as { offsetWidth?: number }).offsetWidth;
        document.documentElement.style.removeProperty('--app-column');
        expect(list().map((b) => [b.querySelector('.emoji')!.textContent, b.querySelector('.count')!.textContent, b.getAttribute('aria-pressed')])).toEqual([
            ['\u{1f44d}', '2', 'false'],
            ['\u{2764}', '1', 'false'],
            ['\u{1f62e}', '1', 'true'],
        ]);
        // A kind in the list toggles ours of it, and the list closes.
        (list()[1] as HTMLButtonElement).click();
        await el.updateComplete;
        expect(got).toEqual([{ key: '@5', emoji: '\u{2764}' }]);
        expect(root.querySelector('.reactions-pop')).toBeNull();
        // Escape closes a list opened again.
        pill.click();
        await el.updateComplete;
        expect(root.querySelector('.reactions-pop')).not.toBeNull();
        await new Promise((r) => setTimeout(r));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await el.updateComplete;
        expect(root.querySelector('.reactions-pop')).toBeNull();
    });

    it('takes the keyboard into the folded list, walks it with the arrows, and Escape gives it back to the pill (audit R-2)', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({
            timestamp: 5,
            reactions: { '\u{1f44d}': { reactors: ['a@b', 'c@d'], mine: false }, '\u{2764}': { reactors: ['e@f'], mine: false }, '\u{1f62e}': { reactors: ['g@h'], mine: true } },
        });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const pill = root.querySelector<HTMLButtonElement>('.reaction--folded')!;
        pill.focus();
        pill.click();
        await el.updateComplete;
        const kinds = [...root.querySelectorAll<HTMLButtonElement>('.reactions-pop .reaction')];
        expect(root.activeElement).toBe(kinds[0]);
        const key = (k: string) => root.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true }));
        key('ArrowRight');
        expect(root.activeElement).toBe(kinds[1]);
        key('End');
        expect(root.activeElement).toBe(kinds[2]);
        key('ArrowDown');
        expect(root.activeElement).toBe(kinds[0]);
        key('ArrowLeft');
        expect(root.activeElement).toBe(kinds[2]);
        await new Promise((r) => setTimeout(r));
        key('Escape');
        await el.updateComplete;
        expect(root.querySelector('.reactions-pop')).toBeNull();
        expect(root.activeElement).toBe(pill);
    });

    it('drops the folded list and its listeners when the fold goes (audit R-1)', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const three = { '\u{1f44d}': { reactors: ['a@b'], mine: false }, '\u{2764}': { reactors: ['e@f'], mine: false }, '\u{1f62e}': { reactors: ['g@h'], mine: false } };
        el.message = row({ timestamp: 5, reactions: three });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const removed: string[] = [];
        const spy = vi.spyOn(document, 'removeEventListener').mockImplementation(function (this: Document, type: string, ...rest: unknown[]) {
            removed.push(type);
            return EventTarget.prototype.removeEventListener.call(this, type, ...(rest as [EventListener]));
        } as typeof document.removeEventListener);
        try {
            root.querySelector<HTMLButtonElement>('.reaction--folded')!.click();
            await el.updateComplete;
            await new Promise((r) => setTimeout(r));
            // Every kind but one withdrawn while the list is open: list and listeners go.
            el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false } } });
            await el.updateComplete;
            await el.updateComplete;
            expect(removed).toEqual(expect.arrayContaining(['pointerdown', 'wheel', 'keydown']));
        } finally {
            spy.mockRestore();
        }
        // The fold back: the list stays shut until a tap opens it.
        el.message = row({ timestamp: 5, reactions: three });
        await el.updateComplete;
        expect(root.querySelector('.reactions-pop')).toBeNull();
        expect(root.querySelector('.reaction--folded')!.getAttribute('aria-expanded')).toBe('false');
    });

    it('closes the folded list on a resize, its place being the pill\'s at the open (audit R-3)', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false }, '\u{2764}': { reactors: ['e@f'], mine: false } } });
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.reaction--folded')!.click();
        await el.updateComplete;
        await new Promise((r) => setTimeout(r));
        expect(root.querySelector('.reactions-pop')).not.toBeNull();
        window.dispatchEvent(new Event('resize'));
        await el.updateComplete;
        expect(root.querySelector('.reactions-pop')).toBeNull();
    });

    it('keeps the folded list open on a phone when the tap puts the keyboard down, at the pill where it went (tester, rc5)', async () => {
        const real = window.matchMedia;
        window.matchMedia = ((q: string) =>
            ({ matches: /pointer:\s*coarse/.test(q) && !/any-pointer/.test(q), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
        const field = document.body.appendChild(document.createElement('textarea'));
        try {
            // The keyboard up: the composer's field has the focus.
            field.focus();
            const el = await mount(document.createElement('aim-message-row'));
            el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false }, '\u{2764}': { reactors: ['e@f'], mine: false } } });
            await el.updateComplete;
            const root = el.shadowRoot!;
            const pill = root.querySelector<HTMLButtonElement>('.reaction--folded')!;
            const h = window.innerHeight;
            let top = Math.round(h * 0.6);
            pill.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 40, right: 90, width: 50, height: 20, x: 40, y: top, toJSON() {} }) as DOMRect;
            // The tap: the field loses the focus to the pill.
            pill.focus();
            pill.click();
            await el.updateComplete;
            await new Promise((r) => setTimeout(r));
            expect(root.querySelector('.reactions-pop')).not.toBeNull();
            // The keyboard goes: the page grows (the height alone resized) and the pinned
            // feed is put back to its bottom (a scroll the app made), the pill moving down with it.
            top = Math.round(h * 0.8);
            window.dispatchEvent(new Event('resize'));
            const feed = document.body.appendChild(document.createElement('div'));
            feed.dispatchEvent(new Event('scroll'));
            feed.remove();
            await new Promise((r) => requestAnimationFrame(() => r(null)));
            await el.updateComplete;
            const pop = root.querySelector<HTMLElement>('.reactions-pop');
            expect(pop).not.toBeNull();
            // Placed at the pill where it is now, not where it was.
            expect(pop!.style.bottom).toBe(`${Math.round(h - top + 6)}px`);
            // A turn of the phone (the width changes) still closes it.
            const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: window.innerWidth + 100 });
            try {
                window.dispatchEvent(new Event('resize'));
                await el.updateComplete;
                expect(root.querySelector('.reactions-pop')).toBeNull();
            } finally {
                if (width) Object.defineProperty(window, 'innerWidth', width);
                else delete (window as { innerWidth?: number }).innerWidth;
            }
        } finally {
            field.remove();
            window.matchMedia = real;
        }
    });

    it('lets a long press on the folded pill open the message menu, as on any pill', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 5, reactions: { '\u{2764}': { reactors: ['e@f'], mine: false }, '\u{1f44d}': { reactors: ['a@b'], mine: false } } });
        await el.updateComplete;
        const menus: unknown[] = [];
        el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent).detail));
        vi.useFakeTimers();
        try {
            el.shadowRoot!.querySelector('.reaction--folded')!.dispatchEvent(
                new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 4, clientX: 30, clientY: 40, bubbles: true, composed: true, cancelable: true }),
            );
            vi.advanceTimersByTime(1000);
        } finally {
            vi.useRealTimers();
            // The finger lifts: the hold on the page's contextmenu ends.
            window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
        }
        expect(menus).toEqual([{ key: '@5', x: 30, y: 40, long: true }]);
    });

    it('keeps the pill on the time line under a caption, above a thread footer\'s row, and a red bubble\'s time beside its warning', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({
            timestamp: 6,
            reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false } },
            content: {
                type: 'media',
                caption: 'the harbour',
                attachments: [{ type: 'file', url: 'https://x.example/f.pdf', name: 'f.pdf', mime: 'application/pdf', size: 9, path: '' }],
            } as Message['content'],
        });
        await el.updateComplete;
        const root = el.shadowRoot!;
        const foot = root.querySelector('.bubble > .reaction-foot')!;
        expect(foot.previousElementSibling!.classList.contains('body--caption')).toBe(true);
        expect(foot.querySelector(':scope > .meta')).not.toBeNull();
        // A thread's footer takes the time line onto its own row; the pill
        // gets a line of its own just above that row.
        el.threadFooter = { count: 2, lastTs: Date.now() * 1000, repliers: [] };
        await el.updateComplete;
        const pill = root.querySelector('.bubble > .reaction-foot')!;
        expect(pill.querySelector('.reaction')).not.toBeNull();
        expect(pill.querySelector('.meta')).toBeNull();
        expect(pill.nextElementSibling!.classList.contains('thread-foot')).toBe(true);
        expect(root.querySelector('.bubble > .thread-foot > .meta')).not.toBeNull();
        expect(root.querySelectorAll('.bubble .meta').length).toBe(1);
        el.threadFooter = null;
        // A red bubble: the pill on its own row, the time stays with the warning.
        el.message = row({ timestamp: 7, is_outgoing: true, reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false } } });
        el.exposed = true;
        await el.updateComplete;
        expect(root.querySelector('.bubble--danger > .reaction-foot > .meta')).toBeNull();
        expect(root.querySelector('.bubble--danger > .reaction-foot .reaction')).not.toBeNull();
        expect(root.querySelector('.bubble--danger > .foot > .meta')).not.toBeNull();
    });

    it('puts a thread footer and the statuses on one row, mirrored: on ours the footer first, on theirs the statuses first; one button, the statuses with their own taps', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        const root = el.shadowRoot!;
        for (const is_outgoing of [false, true]) {
            el.message = row({ timestamp: is_outgoing ? 9 : 8, is_outgoing });
            el.seenCount = 2;
            el.threadFooter = { count: 4, lastTs: Date.now() * 1000, repliers: [{ jid: 'a@b', name: 'A' }] };
            await el.updateComplete;
            const foot = root.querySelector('.bubble > .thread-foot')!;
            expect([...foot.children].map((c) => c.className.split(' ')[0])).toEqual(is_outgoing ? ['thread', 'meta'] : ['meta', 'thread']);
            const button = foot.querySelector(':scope > button.thread')!;
            expect(button.querySelector('.replies')?.textContent?.trim()).toBe('4 replies');
            expect(button.querySelector('.meta, .read-eye')).toBeNull();
            // The one time line of the bubble is the footer's row.
            expect(root.querySelectorAll('.bubble .meta').length).toBe(1);
            expect(root.querySelector('.bubble > .meta')).toBeNull();
            // The footer opens the thread; the eye opens its readers, not the thread.
            const opened: unknown[] = [];
            el.addEventListener('open-thread', (e) => opened.push((e as CustomEvent).detail));
            button.querySelector<HTMLElement>('.replies')!.click();
            expect(opened).toHaveLength(1);
            const readers: unknown[] = [];
            el.addEventListener('seen-readers', (e) => readers.push((e as CustomEvent).detail));
            foot.querySelector<HTMLButtonElement>(':scope > .meta button.read-eye--seen')!.click();
            expect(readers).toHaveLength(1);
            expect(opened).toHaveLength(1);
        }
        // A red bubble keeps its warning beside the time; the footer goes above them.
        el.message = row({ timestamp: 10, is_outgoing: true });
        el.exposed = true;
        await el.updateComplete;
        expect(root.querySelector('.bubble > .thread-foot')).toBeNull();
        expect(root.querySelector('.bubble--danger > button.thread + .foot > .meta')).not.toBeNull();
        el.threadFooter = null;
        el.seenCount = 0;
        el.exposed = false;
        await el.updateComplete;
        expect(root.querySelector('.bubble > .meta')).not.toBeNull();
    });

    it('gives up the thread footer\'s words before its row wraps: the short stamp, then one face, then a second line', async () => {
        // No layout here: the footer row's overflow is stubbed by how much it
        // has given up (data-fit), the room it has set per case.
        const needs: Record<string, number> = { '': 400, '1': 340, '2': 290, '3': 200 };
        let room = 0;
        const foot = (e: Element) => e.classList?.contains('thread-foot');
        const sw = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return foot(this) ? needs[this.dataset.fit ?? '']! : 0;
        });
        const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return foot(this) ? room : 0;
        });
        try {
            const el = await mount(document.createElement('aim-message-row'));
            const root = el.shadowRoot!;
            el.message = row({ timestamp: 11, is_outgoing: true });
            el.seenCount = 1;
            const repliers = [{ jid: 'a@b', name: 'A' }, { jid: 'c@d', name: 'C' }, { jid: 'e@f', name: 'E' }];
            const fits: Array<string | undefined> = [];
            for (const r of [500, 360, 300, 250]) {
                room = r;
                el.threadFooter = { count: 5, lastTs: Date.now() * 1000, repliers: [...repliers] };
                await el.updateComplete;
                fits.push(root.querySelector<HTMLElement>('.bubble > .thread-foot')!.dataset.fit);
            }
            // Wide: all of it; then "just now" for "Last reply just now"; then one face; a second line last.
            expect(fits).toEqual([undefined, '1', '2', '3']);
            const f = root.querySelector('.bubble > .thread-foot button.thread')!;
            expect(f.querySelector('.last .long')?.textContent).toBe('Last reply just now');
            expect(f.querySelector('.last .short')?.textContent).toBe('just now');
            // Room again: back to the whole footer.
            room = 500;
            el.threadFooter = { count: 6, lastTs: Date.now() * 1000, repliers: [...repliers] };
            await el.updateComplete;
            expect(root.querySelector<HTMLElement>('.bubble > .thread-foot')!.dataset.fit).toBeUndefined();
        } finally {
            sw.mockRestore();
            cw.mockRestore();
        }
    });

    it('toggles a reaction from its chip and asks for the menu on a right-click', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 5, reactions: { '\u{1f44d}': { reactors: ['a@b'], mine: false } } });
        await el.updateComplete;
        const got: Array<[string, unknown]> = [];
        for (const name of ['react', 'message-menu']) {
            el.addEventListener(name, (e) => got.push([name, (e as CustomEvent).detail]));
        }
        el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction')!.click();
        el.shadowRoot!.querySelector('.bubble')!.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }),
        );
        expect(got).toEqual([
            ['react', { key: '@5', emoji: '\u{1f44d}' }],
            ['message-menu', { key: '@5', x: 10, y: 20, long: false }],
        ]);
    });

    it('puts the sender picture at the foot of a run, on the bubble side', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ from_jid: PAVEL });
        el.avatarAcc = ACC;
        el.avatarJid = PAVEL;
        el.showAvatar = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.gutter aim-avatar')).not.toBeNull();
        el.showAvatar = false;
        await el.updateComplete;
        // The gutter stays, so the run's bubbles line up.
        expect(el.shadowRoot!.querySelector('.gutter')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.gutter aim-avatar')).toBeNull();
    });

    it('offers Retry on an upload that failed', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.upload = {
            id: 'up-3', chat: PAVEL, name: 'a.pdf', size: 10, mime: 'application/pdf',
            preview: '', url: '', loaded: 0, total: 10, error: 'HTTP 413',
        };
        await el.updateComplete;
        const got: unknown[] = [];
        el.addEventListener('retry-upload', (e) => got.push((e as CustomEvent).detail));
        [...el.shadowRoot!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')!.click();
        expect(got).toEqual([{ id: 'up-3' }]);
    });
});

describe('<aim-composer> for the chat page', () => {
    it('draws the banner and the tray, and reports each of them, with no padlock (the header has it)', async () => {
        const el = await mount(document.createElement('aim-composer'));
        el.banner = { title: 'Reply to Pavel', body: 'the line', cancel: 'Cancel reply' };
        el.tray = [{ id: 'q-1', file: new File(['x'], 'x.txt'), name: 'x.txt', size: 1, mime: 'text/plain', preview: '' }];
        el.value = 'seeded';
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.banner strong')?.textContent).toBe('Reply to Pavel');
        expect(root.querySelector('textarea')!.value).toBe('seeded');
        expect(root.querySelector('.lock')).toBeNull();
        const got: string[] = [];
        for (const name of ['cancel-banner', 'unattach', 'draft-input']) {
            el.addEventListener(name, () => got.push(name));
        }
        root.querySelector<HTMLButtonElement>('.banner .x')!.click();
        root.querySelector<HTMLButtonElement>('.tile .x')!.click();
        const area = root.querySelector('textarea')!;
        area.value = 'typed';
        area.dispatchEvent(new Event('input'));
        expect(got).toEqual(['cancel-banner', 'unattach', 'draft-input']);
    });

    it('sends with only a file queued, but not while editing', async () => {
        const el = await mount(document.createElement('aim-composer'));
        el.tray = [{ id: 'q-1', file: new File(['x'], 'x.txt'), name: 'x.txt', size: 1, mime: 'text/plain', preview: '' }];
        await el.updateComplete;
        const send = el.shadowRoot!.querySelector<HTMLButtonElement>('.send')!;
        expect(send.disabled).toBe(false);
        el.editing = true;
        await el.updateComplete;
        expect(send.disabled).toBe(true);
    });
});

describe('the chat search counter', () => {
    const base = {
        open: true, query: 'x', server: false, remoteAvailable: false, online: true, hits: [] as Message[],
        hitIndex: -1, complete: false, searching: false, searched: false, failed: false, focus: 0,
    };
    it('reads as Qt\'s does', () => {
        expect(counter({ ...base, searching: true })).toBe('…');
        expect(counter({ ...base, searched: true, failed: true })).toBe('!');
        expect(counter({ ...base, searched: true, complete: true })).toBe('none');
        expect(counter({ ...base, searched: true, hits: [row({}), row({})], hitIndex: 0 })).toBe('1/2+');
        expect(counter({ ...base, searched: true, hits: [row({})], hitIndex: 0, complete: true })).toBe('1/1');
    });
});

/** The chat page on the mock, as the shell draws it, with every frame kept. */
async function page(jid = PAVEL) {
    const mock = new MockTransport({ autoScript: false });
    // What the backend hears from the mock, so a test can say what tacky would.
    let hear: (frame: InboundFrame) => void = () => undefined;
    const start = mock.start.bind(mock);
    mock.start = (onFrame) => {
        hear = onFrame;
        return start(onFrame);
    };
    const event = (module: string, name: string, args: Record<string, JsonValue>) => hear(['event', module, name, args]);
    const backend = new Backend(mock, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    // Requests too (`message react` is one): what was asked, whatever came back.
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.callNotice = noticeFor(s.callNotices, s.activeAccount, s.openChat);
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    await mount(view);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    await mount(overlays);
    const rows = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')];
    const rowOf = (ts: number) => rows().find((r) => r.message?.timestamp === ts)!;
    const done = async () => {
        await backend.stop();
        view.remove();
        overlays.remove();
    };
    return { store, view, overlays, backend, frames, rows, rowOf, event, done };
}

function rightClick(el: Element) {
    el.shadowRoot!.querySelector('.bubble')!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 50, clientY: 60 }),
    );
}

describe('<aim-chat-view> with the store', () => {
    const own = HISTORY[PAVEL]!.find((m) => m.is_outgoing && !m.retracted)!;
    const theirs = HISTORY[PAVEL]![0]!;

    it('pins a message from its menu: the pin in its meta line and the bar over the feed, which goes to it; its menu unpins it', async () => {
        const { store, view, rowOf, done } = await page();
        rightClick(rowOf(theirs.timestamp));
        // Pavel's subscription is mutual: one "Pin…" opens "Pin for me" and "Pin for both" in its place (#148).
        store.ui.state.menu!.items.find((i) => i.label === 'Pin…')!.run();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Back', 'Pin for me', 'Pin for both']);
        store.ui.state.menu!.items.find((i) => i.label === 'Pin for me')!.run();
        store.ui.closeMenu();
        await settle();
        await view.updateComplete;
        const row = rowOf(theirs.timestamp);
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.meta .pinned')).not.toBeNull();
        expect(row.shadowRoot!.querySelector('.meta .pinned.shared')).toBeNull();
        const bar = view.shadowRoot!.querySelector('aim-pinned-bar')!;
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.label')!.textContent).toBe('Pinned for me');
        const goto = vi.spyOn(store.history, 'gotoTimestamp');
        bar.shadowRoot!.querySelector<HTMLButtonElement>('.go')!.click();
        expect(goto).toHaveBeenCalledWith(theirs.timestamp);
        // The strip's cross asks first (issue #174; the user, 2026-11-30); the menu reads one Unpin (issue #175), no Pin…, and it unpins.
        expect(bar.shadowRoot!.querySelector('.unpin')).not.toBeNull();
        rightClick(rowOf(theirs.timestamp));
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        expect(labels).toContain('Unpin');
        expect(labels).not.toContain('Pin…');
        store.ui.state.menu!.items.find((i) => i.label === 'Unpin')!.run();
        store.ui.closeMenu();
        await settle();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
        await done();
    });

    it('tells the pinned bar where the reader is on a scroll: the newest row on screen, or the end (#145)', async () => {
        const { store, view, rowOf, done } = await page();
        const pinIt = async (ts: number) => {
            rightClick(rowOf(ts));
            // Pin… opens the choice in the menu's place (#148).
            store.ui.state.menu!.items.find((i) => i.label === 'Pin…')!.run();
            store.ui.state.menu!.items.find((i) => i.label === 'Pin for me')!.run();
            store.ui.closeMenu();
            await settle();
            await view.updateComplete;
        };
        const texts = view.messages.filter((m) => !m.is_outgoing && !m.retracted && m.content?.type === 'text');
        const older = texts[0]!;
        const newer = texts[texts.length - 1]!;
        expect(newer.timestamp).toBeGreaterThan(older.timestamp);
        await pinIt(older.timestamp);
        await pinIt(newer.timestamp);
        const bar = view.shadowRoot!.querySelector('aim-pinned-bar')!;
        await bar.updateComplete;
        const shown = () => bar.shadowRoot!.querySelector('.label')!.textContent;
        expect(shown()).toBe('Pinned for me 1 of 2');
        // The feed laid out: rows 40px apart, 120px of it on screen, scrolled to the top.
        const el = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
        const rows = [...el.querySelectorAll<HTMLElement>('[data-key]')];
        rows.forEach((r, i) => Object.defineProperty(r, 'offsetTop', { configurable: true, get: () => i * 40 }));
        Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => rows.length * 40 });
        Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 120 });
        const follow = vi.spyOn(bar, 'follow');
        const scrollTo = async (top: number) => {
            el.scrollTop = top;
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: top ? 100 : -100 }));
            el.dispatchEvent(new Event('scroll'));
            await settle();
            await bar.updateComplete;
        };
        // The older pin's row on screen, the newer far below: the older one shows.
        const at = rows.findIndex((r) => Number(r.dataset.ts) === older.timestamp);
        await scrollTo(Math.max(0, at * 40 - 40));
        expect(follow).toHaveBeenCalled();
        const place = follow.mock.lastCall![0];
        expect(place).toBeGreaterThanOrEqual(older.timestamp);
        expect(place).toBeLessThan(newer.timestamp);
        expect(shown()).toBe('Pinned for me 2 of 2');
        // At the end: the newest.
        await scrollTo(rows.length * 40 - 120);
        expect(follow.mock.lastCall![0]).toBe(Infinity);
        expect(shown()).toBe('Pinned for me 1 of 2');
        await done();
    });

    it('gives a call row the pictures gutter where a message on its side has one, so it lines up', async () => {
        // The user, 2026-10-23: "loook at call items: they look inconssistent. use standart items".
        const { view, rows, done } = await page();
        await settle();
        await view.updateComplete;
        const calls = () => [...view.shadowRoot!.querySelectorAll('aim-call-log-row')];
        const out = (c: AimCallLogRow) => messageCall(c.message!)?.direction === 'out';
        expect(calls().some(out)).toBe(true);
        expect(calls().some((c) => !out(c))).toBe(true);
        const ownHas = !!rows().find((r) => r.message?.is_outgoing)!.avatarJid;
        for (const c of calls()) expect(c.gutter).toBe(out(c) ? ownHas : true);
        // Our rows say who sent them: our calls take the gutter too, though
        // the call rows themselves carry no sender.
        view.messages = view.messages.map((m) => (m.is_outgoing ? { ...m, from_jid: ACC } : m.content?.type === 'call' ? { ...m, from_jid: '' } : m));
        await view.updateComplete;
        expect(!!rows().find((r) => r.message?.is_outgoing)!.avatarJid).toBe(true);
        for (const c of calls()) expect(c.gutter).toBe(true);
        // Their rows with no sender have no gutter: nor have their calls.
        view.messages = view.messages.map((m) => (!m.is_outgoing && m.content?.type !== 'call' ? { ...m, from_jid: '' } : m));
        await view.updateComplete;
        for (const c of calls()) expect(c.gutter).toBe(out(c));
        await done();
    });

    it('opens the message menu with the reaction bar, and a pick reacts', async () => {
        const { store, frames, rowOf, done } = await page();
        rightClick(rowOf(theirs.timestamp));
        const menu = store.ui.state.menu!;
        // "Reply in thread" only with "Threads" on (threads.test.ts).
        // #148: one order, in groups; Pin… opens the choice.
        expect(menu.items.map((i) => (i.separator ? '| ' : '') + i.label)).toEqual(['Reply', 'Forward…', 'Copy text', 'Pin…', 'Select', '| View XML', '| Delete locally']);
        expect(menu.quick?.emoji).toHaveLength(6);
        menu.quick!.pick('\u{1f44d}');
        expect(frames('message', 'react')).toEqual([
            { acc: ACC, chat: PAVEL, id: mockId(theirs.timestamp), emoji: '\u{1f44d}' },
        ]);
        await done();
    });

    it('opens the short menu of its own for our message that did not go out, with no reaction bar (#148)', async () => {
        const { store, view, rowOf, done } = await page();
        view.messages = view.messages.map((m) => (m.timestamp === own.timestamp ? { ...m, server_status: 'failed' } : m));
        await view.updateComplete;
        rightClick(rowOf(own.timestamp));
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => (i.separator ? '| ' : '') + i.label)).toEqual(['Retry', '| Edit', 'Copy text', '| View XML', '| Delete']);
        expect(menu.quick).toBeUndefined();
        expect(menu.head).toBeUndefined();
        await done();
    });

    it('says so when tacky refuses a reaction that is not one emoji, and keeps the row as it was', async () => {
        const { store, frames, rowOf, done } = await page();
        rightClick(rowOf(theirs.timestamp));
        const before = store.state.messages.find((m) => m.timestamp === theirs.timestamp)!.reactions;
        store.ui.state.menu!.quick!.pick('+1');
        expect(frames('message', 'react')).toEqual([{ acc: ACC, chat: PAVEL, id: mockId(theirs.timestamp), emoji: '+1' }]);
        await vi.waitFor(() => expect(store.ui.state.toast).toBe('Reaction not sent: "+1" is not one emoji'), WAIT);
        expect(store.state.messages.find((m) => m.timestamp === theirs.timestamp)!.reactions).toEqual(before);
        await done();
    });

    it('offers Edit and Delete… on an own message, and Delete… asks for everyone or on this device', async () => {
        const { store, frames, rowOf, done } = await page();
        rightClick(rowOf(own.timestamp));
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toContain('Edit');
        expect(items.map((i) => i.label)).not.toContain('Delete locally');
        items.find((i) => i.label === 'Delete…')!.run();
        await settle();
        const dialog = store.ui.state.dialog!;
        expect(dialog).toMatchObject({ confirm: 'Delete for everyone', alternate: 'Delete on this device', danger: true });
        expect(dialog.type === 'confirm' && dialog.text).toBe('For everyone, it will read “Message retracted”; the text stays in its history here.');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await settle();
        expect(frames('message', 'retract')).toEqual([{ acc: ACC, chat: PAVEL, id: mockId(own.timestamp) }]);
        await done();
    });

    it('keeps an edit and a retraction as Edit history with preserve_history unset (on), and shows them in its sheet', async () => {
        // The user, 2026-10-25: "we are never deleting messages in any protocol",
        // and preserve_history is the master switch, on by default.
        const { store, rowOf, done } = await page();
        const chat = CHATS.find((c) => c.jid === PAVEL)!;
        const plain = { ...own, edited: false, retracted: false, has_history: false };
        expect(menuItems('message', { acc: ACC, chat, message: plain }, store).map((i) => i.label)).not.toContain('Edit history');
        const before = messageBody(store.state.messages.find((m) => m.timestamp === own.timestamp)!);
        store.api.messageEdit(ACC, PAVEL, mockId(own.timestamp), 'changed');
        await settle();
        store.api.messageRetract(ACC, PAVEL, mockId(own.timestamp));
        await settle();
        const row = store.state.messages.find((m) => m.timestamp === own.timestamp)!;
        expect(row.retracted).toBe(true);
        expect(row.has_history).toBe(true);
        const el = rowOf(own.timestamp);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body.retracted')?.textContent?.trim()).toBe('Message retracted');
        rightClick(el);
        const item = store.ui.state.menu!.items.find((i) => i.label === 'Edit history');
        expect(item).toBeDefined();
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Delete');
        store.ui.closeMenu();
        const revisions = await store.api.messageRevisions(ACC, PAVEL, mockId(own.timestamp));
        expect(revisions.map((r) => [r.kind, r.body])).toEqual([
            [own.edited ? 'edit' : 'original', before],
            ['edit', 'changed'],
            ['retract', ''],
        ]);
        const sheet = document.createElement('aim-message-history');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.chat = PAVEL;
        sheet.messageKey = mockId(own.timestamp);
        document.body.append(sheet);
        await vi.waitFor(() => expect(sheet.shadowRoot!.querySelectorAll('li')).toHaveLength(3), WAIT);
        const texts = [...sheet.shadowRoot!.querySelectorAll('li .text')].map((t) => t.textContent!.trim());
        expect(texts).toEqual([before, 'changed', 'Message retracted']);
        expect(sheet.shadowRoot!.querySelector('li .head span')!.textContent).toBe('Original');
        sheet.remove();
        await done();
    });

    it('"Show history" under a retracted message opens its kept forms, the edit and the original (the report of 2026-11-23)', async () => {
        // The tombstone's link named the row by its stamp while the sheet reads
        // `messageKey`: `message revisions` went out with an empty id and the
        // window said "No earlier versions of this message were kept." for
        // every retracted message, ours and the peer's.
        const { store, overlays, rowOf, frames, done } = await page();
        const before = messageBody(store.state.messages.find((m) => m.timestamp === own.timestamp)!);
        store.api.messageEdit(ACC, PAVEL, mockId(own.timestamp), 'changed');
        await settle();
        store.api.messageRetract(ACC, PAVEL, mockId(own.timestamp));
        await settle();
        const el = rowOf(own.timestamp);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.show-history')!.click();
        await settle();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-history', props: { acc: ACC, chat: PAVEL, messageKey: mockId(own.timestamp) } });
        const sheet = await vi.waitFor(() => {
            const s = overlays.shadowRoot!.querySelector('aim-message-history');
            expect(s?.shadowRoot?.querySelectorAll('li')).toHaveLength(3);
            return s!;
        }, WAIT);
        const texts = [...sheet.shadowRoot!.querySelectorAll('li .text')].map((t) => t.textContent!.trim());
        expect(texts).toEqual([before, 'changed', 'Message retracted']);
        expect(sheet.shadowRoot!.textContent).not.toContain('No earlier versions');
        expect(frames('message', 'revisions').at(-1)).toEqual({ acc: ACC, chat: PAVEL, id: mockId(own.timestamp) });
        await done();
    });

    it('"Show history" under a retraction the peer sent opens what the message said, asked by its id', async () => {
        const { store, view, overlays, rowOf, done } = await page();
        const said = messageBody(theirs);
        // libtacky kept the form (has_history); what it answers for it.
        const kept = [
            { timestamp: theirs.timestamp, kind: 'original', body: said, attachments: [], encryption: '' },
            { timestamp: theirs.timestamp + 1, kind: 'retract', body: '', attachments: [], encryption: '' },
        ];
        const asked: string[] = [];
        vi.spyOn(store.api, 'messageRevisions').mockImplementation((_acc, _chat, key) => {
            asked.push(key);
            return Promise.resolve(key === mockId(theirs.timestamp) ? kept : []);
        });
        view.messages = store.state.messages.map((m) => (m.timestamp === theirs.timestamp ? { ...m, retracted: true, has_history: true } : m));
        await view.updateComplete;
        const el = rowOf(theirs.timestamp);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.show-history')!.click();
        await settle();
        const sheet = await vi.waitFor(() => {
            const s = overlays.shadowRoot!.querySelector('aim-message-history');
            expect(s?.shadowRoot?.querySelectorAll('li')).toHaveLength(2);
            return s!;
        }, WAIT);
        expect(asked).toEqual([mockId(theirs.timestamp)]);
        expect([...sheet.shadowRoot!.querySelectorAll('li .text')].map((t) => t.textContent!.trim())).toEqual([said, 'Message retracted']);
        await done();
    });

    it('offers Edit history only on a message that has one', async () => {
        const { store, done } = await page();
        const chat = CHATS.find((c) => c.jid === PAVEL)!;
        const retracted = HISTORY[PAVEL]!.find((m) => m.retracted)!;
        const labels = (message: Message) => menuItems('message', { acc: ACC, chat, message }, store).map((i) => i.label);
        expect(labels(retracted)).not.toContain('Edit history');
        expect(labels({ ...theirs, edited: true })).not.toContain('Edit history');
        expect(labels({ ...retracted, has_history: true })).toContain('Edit history');
        expect(labels({ ...theirs, edited: true, has_history: true })).toContain('Edit history');
        const sheet = document.createElement('aim-message-history');
        sheet.store = store;
        sheet.acc = ACC;
        sheet.chat = PAVEL;
        sheet.messageKey = mockId(retracted.timestamp);
        document.body.append(sheet);
        await vi.waitFor(() => expect(sheet.shadowRoot!.textContent).toContain('No earlier versions of this message were kept.'), WAIT);
        sheet.remove();
        await done();
    });

    it('with preserve_history off keeps nothing: no Edit history after an edit and a retraction, and Delete says so', async () => {
        const { store, rowOf, done } = await page();
        store.settings.set('preserve_history', '0');
        await settle();
        store.api.messageEdit(ACC, PAVEL, mockId(own.timestamp), 'changed');
        await settle();
        const el = rowOf(own.timestamp);
        rightClick(el);
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Edit history');
        store.ui.state.menu!.items.find((i) => i.label === 'Delete…')!.run();
        await settle();
        const dialog = store.ui.state.dialog!;
        expect(dialog.type === 'confirm' && dialog.text).toBe('For everyone, it will read “Message retracted”, and the text is not kept.');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await settle();
        const row = store.state.messages.find((m) => m.timestamp === own.timestamp)!;
        expect(row.retracted).toBe(true);
        expect(row.has_history).toBeFalsy();
        expect(await store.api.messageRevisions(ACC, PAVEL, mockId(own.timestamp))).toEqual([]);
        await done();
    });

    it('turning preserve_history off erases what was kept: the row no longer offers Edit history', async () => {
        const { store, done } = await page();
        const chat = CHATS.find((c) => c.jid === PAVEL)!;
        store.api.messageEdit(ACC, PAVEL, mockId(own.timestamp), 'changed');
        await settle();
        expect((await store.api.messageRevisions(ACC, PAVEL, mockId(own.timestamp))).length).toBe(2);
        store.settings.set('preserve_history', '0');
        await settle();
        expect(await store.api.messageRevisions(ACC, PAVEL, mockId(own.timestamp))).toEqual([]);
        // Back on, keeping starts again from the next edit.
        store.settings.set('preserve_history', '1');
        await settle();
        store.api.messageEdit(ACC, PAVEL, mockId(own.timestamp), 'again');
        await settle();
        const row = store.state.messages.find((m) => m.timestamp === own.timestamp)!;
        expect(menuItems('message', { acc: ACC, chat, message: row }, store).map((i) => i.label)).toContain('Edit history');
        await done();
    });

    it('names a room reply by the name the room knows, slash and all', async () => {
        const { store, view, rowOf, event, done } = await page(ROOM);
        // The newest of theirs: drawn whichever page is up, the one the open
        // drew or the newest the mock's connected (half a second on) reads again.
        const m = HISTORY[ROOM]!.findLast((x) => !x.is_outgoing && x.from_jid)!;
        // The room's map landed first: a <Changed> ahead of it has no map to
        // go into, and the late answer would name the sender as before.
        authors(store).names(ACC, ROOM);
        await vi.waitFor(() => expect(authors(store).names(ACC, ROOM)[m.from_jid!]).toBeTruthy(), WAIT);
        event('author', 'Changed', { acc: ACC, chat: ROOM, from: m.from_jid!, name: 'AC/DC' });
        await vi.waitFor(async () => {
            await view.updateComplete;
            expect(rowOf(m.timestamp)).toBeTruthy();
        }, WAIT);
        rightClick(rowOf(m.timestamp));
        store.ui.state.menu!.items.find((i) => i.label === 'Reply')!.run();
        await view.updateComplete;
        const composer = view.shadowRoot!.querySelector('aim-composer')!;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Reply to AC/DC');
        await done();
    });

    it("keeps a member's Mention in the field when the page is drawn again", async () => {
        const { store, view, done } = await page(ROOM);
        const composer = view.shadowRoot!.querySelector('aim-composer')!;
        mentionAsks(store).ask({ acc: ACC, room: ROOM, nick: 'mira' });
        const area = composer.shadowRoot!.querySelector('textarea')!;
        await vi.waitFor(() => expect(area.value).toBe('mira: '), WAIT);
        // The chat's draft has it too, so a redraw (anything arriving brings
        // one) does not put the draft from before back over it.
        expect(drafts(store).get(ACC, ROOM).text).toBe('mira: ');
        view.requestUpdate();
        await view.updateComplete;
        await composer.updateComplete;
        expect(area.value).toBe('mira: ');
        await done();
    });

    it('offers Delete… on ours in a room, Delete locally on another\'s (anotherim-js#99)', async () => {
        const { store, done } = await page(ROOM);
        const chat = CHATS.find((c) => c.jid === ROOM)!;
        const m = { ...HISTORY[ROOM]!.at(-1)!, is_outgoing: true };
        const labels = menuItems('message', { acc: ACC, chat, message: m }, store).map((i) => i.label);
        expect(labels).toContain('Edit');
        expect(labels).toContain('Delete…');
        expect(labels).not.toContain('Delete locally');
        const theirs = menuItems('message', { acc: ACC, chat, message: { ...m, is_outgoing: false } }, store).map((i) => i.label);
        expect(theirs).toContain('Delete locally');
        expect(theirs).not.toContain('Delete…');
        await done();
    });

    it('puts up the reply banner from the menu and sends with reply_to_id', async () => {
        const { store, view, frames, rowOf, done } = await page();
        rightClick(rowOf(theirs.timestamp));
        store.ui.state.menu!.items.find((i) => i.label === 'Reply')!.run();
        await view.updateComplete;
        const composer = view.shadowRoot!.querySelector('aim-composer')!;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Reply to Pavel');
        const area = composer.shadowRoot!.querySelector('textarea')!;
        area.value = 'it did';
        area.dispatchEvent(new Event('input'));
        composer.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(frames('message', 'send')).toEqual([
            { acc: ACC, chat: PAVEL, body: 'it did', reply_to_id: mockId(theirs.timestamp) },
        ]);
        await view.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner')).toBeNull();
        await done();
    });

    it('keeps a draft with its chat', async () => {
        const { store, view, done } = await page();
        drafts(store).setText(ACC, PAVEL, 'for later');
        await store.openChat('mira@example.org');
        await view.updateComplete;
        const area = () => view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
        await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
        expect(area().value).toBe('');
        await store.openChat(PAVEL);
        await view.updateComplete;
        await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
        expect(area().value).toBe('for later');
        await done();
    });

    it('opens the search bar on Ctrl+F in place of the header', async () => {
        const { store, view, done } = await page();
        const e = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('aim-chat-search-bar')).not.toBeNull();
        await done();
    });

    it('turns the header into the selection bar, and Copy joins the bodies oldest first', async () => {
        const { store, view, done } = await page();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        const [a, b] = HISTORY[PAVEL]!;
        selection(store).toggle(b!);
        selection(store).toggle(a!);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('header .count')?.textContent?.trim()).toBe('2 selected');
        view.shadowRoot!.querySelector<HTMLButtonElement>('header button[title="Copy"]')!.click();
        // Each message as Telegram exports it: who, the local stamp, the words; a blank line between.
        expect(copied).toEqual([
            `${PAVEL}, [${exportStamp(a!.timestamp)}]\nDid the archive relink after the another-zippy trim?\n\n` +
                `${ACC}, [${exportStamp(b!.timestamp)}]\nIt did, once I deleted the old one. Five megabytes smaller.`,
        ]);
        expect(selection(store).count).toBe(0);
        await done();
    });

    // The owner, 2026-12-07: Forward, Copy, Delete in words with their counts, Cancel at the end.
    it('lays the bar out Forward, Copy, Delete, Cancel; Copy of several leaves a file alone out, and is off with files alone', async () => {
        const { store, view, done } = await page();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        const [a, b] = HISTORY[PAVEL]!;
        const file = (ts: number): Message => ({
            ...a!,
            id: `sel-file-${ts}`,
            timestamp: ts,
            content: { type: 'media', caption: '', attachments: [attachment({ url: `https://example.org/${ts}.png`, name: `${ts}.png`, mime: 'image/png' })] },
        } as Message);
        const pic = file(b!.timestamp + 1);
        selection(store).toggle(a!);
        selection(store).toggle(b!);
        selection(store).toggle(pic);
        await view.updateComplete;
        const root = view.shadowRoot!;
        const order = [...root.querySelectorAll<HTMLButtonElement>('header button')].map((x) => x.dataset.act ?? x.className.replace(/.*\b(pick-\w+)\b.*/, '$1'));
        const del = order[2]!;
        expect(del).toMatch(/^delete(-locally)?$/);
        expect(order).toEqual(['forward', 'copy', del, 'pick-cancel']);
        expect(root.querySelector('header button[title="Reply"], header button[title="View XML"], header button[title="Edit"]')).toBeNull();
        const n = (act: string) => root.querySelector(`header .pick-main[data-act="${act}"] .pick-n`)!.textContent!.trim();
        expect([n('forward'), n('copy'), n(del)]).toEqual(['3', '2', '3']);
        expect(root.querySelector('header .pick-main[data-act="copy"] .pick-word')!.textContent).toBe('Copy');
        root.querySelector<HTMLButtonElement>('header .pick-main[data-act="copy"]')!.click();
        // The two with words, as Telegram exports them; the picture has none to copy.
        expect(copied).toEqual([
            `${PAVEL}, [${exportStamp(a!.timestamp)}]\nDid the archive relink after the another-zippy trim?\n\n` +
                `${ACC}, [${exportStamp(b!.timestamp)}]\nIt did, once I deleted the old one. Five megabytes smaller.`,
        ]);
        expect(selection(store).count).toBe(0);
        // Files alone: Copy stays, off, saying why.
        selection(store).toggle(pic);
        selection(store).toggle(file(b!.timestamp + 2));
        await view.updateComplete;
        const copy = root.querySelector<HTMLButtonElement>('header .pick-main[data-act="copy"]')!;
        expect(copy.disabled).toBe(true);
        expect(copy.title).toBe('No text to copy');
        expect(n('copy')).toBe('0');
        copy.click();
        expect(copied).toHaveLength(1);
        expect(selection(store).count).toBe(2);
        await done();
    });

    // Search and picks at once, Telegram's way (2026-11-26): the search keeps
    // its query and steps while messages are picked, and the picks' actions
    // stay in reach -- the header on a wide window, the bottom on a phone.
    it('keeps the search open beside picked messages: the bar in the header, the search under it, Copy and Forward on the picks', async () => {
        const { store, view, done } = await page();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        const [a, b] = HISTORY[PAVEL]!;
        const search = chatSearch(store);
        search.open();
        search.setQuery('archive');
        selection(store).toggle(a!);
        selection(store).toggle(b!);
        await view.updateComplete;
        const root = view.shadowRoot!;
        expect(root.querySelector('header .count')?.textContent?.trim()).toBe('2 selected');
        expect(root.querySelector('header aim-chat-search-bar')).toBeNull();
        expect(root.querySelector('.main > .search-row aim-chat-search-bar')).not.toBeNull();
        expect(root.querySelector('.pick-bar')).toBeNull();
        root.querySelector<HTMLButtonElement>('header button[title="Copy"]')!.click();
        expect(copied).toHaveLength(1);
        expect(copied[0]!.split('\n\n')).toHaveLength(2);
        // The copy ends the selection, not the search: its bar goes back up, the query kept.
        expect(selection(store).count).toBe(0);
        expect(search.state.open).toBe(true);
        expect(search.state.query).toBe('archive');
        await view.updateComplete;
        expect(root.querySelector('header aim-chat-search-bar')).not.toBeNull();
        expect(root.querySelector('.search-row')).toBeNull();
        // Forward takes the picks to the picker, the search still open.
        selection(store).toggle(a!);
        await view.updateComplete;
        root.querySelector<HTMLButtonElement>('header button[title="Forward…"]')!.click();
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('forward');
        expect(search.state.open).toBe(true);
        expect(selection(store).count).toBe(0);
        store.ui.close();
        // Esc: the picks first, the search on the second.
        selection(store).toggle(a!);
        await view.updateComplete;
        const esc = () => dispatchShortcut(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }), store);
        expect(esc()).toBe(true);
        expect(selection(store).count).toBe(0);
        expect(search.state.open).toBe(true);
        expect(esc()).toBe(true);
        expect(search.state.open).toBe(false);
        expect(store.state.openChat).toBe(PAVEL);
        await done();
    });

    it('on a phone keeps the chat\'s header with Done, the picks\' round panel at the bottom over the input bar', async () => {
        const real = window.matchMedia;
        window.matchMedia = ((q: string) =>
            ({ matches: q === '(max-width: 720px)', media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
        try {
            const { store, view, done } = await page();
            const copied: string[] = [];
            vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
            const [a, b] = HISTORY[PAVEL]!;
            const root = view.shadowRoot!;
            // Picked alone: the chat's own header, Done at its end; the panel at the bottom.
            selection(store).toggle(a!);
            await view.updateComplete;
            expect(root.querySelector('header .count')).toBeNull();
            expect(root.querySelector('header .who-button')).not.toBeNull();
            expect(root.querySelector('header .pick-done')).not.toBeNull();
            let bar = root.querySelector('.main > .pick-bar.pick-panel')!;
            expect(bar.querySelector('.pick-pill')?.textContent?.trim()).toBe('1 selected');
            // Delete, the count, Copy, Forward, in that order.
            expect([...bar.querySelectorAll('.pick-float > *')].map((e) => e.className.match(/pick-(delete|spacer|pill|copy|forward)/)?.[1])).toEqual([
                'delete',
                'spacer',
                'pill',
                'copy',
                'forward',
            ]);
            // In the input bar's place: what follows it is hidden (`.pick-bar ~ *`).
            expect(root.querySelector('.pick-bar ~ aim-composer')).not.toBeNull();
            // With the search open, the search keeps the header and the panel the bottom.
            chatSearch(store).open();
            selection(store).toggle(b!);
            await view.updateComplete;
            expect(root.querySelector('header aim-chat-search-bar')).not.toBeNull();
            expect(root.querySelector('.search-row')).toBeNull();
            bar = root.querySelector('.main > .pick-bar.pick-panel')!;
            expect(bar.querySelector('.pick-pill')?.textContent?.trim()).toBe('2 selected');
            bar.querySelector<HTMLButtonElement>('button.pick-copy')!.click();
            expect(copied).toHaveLength(1);
            expect(chatSearch(store).state.open).toBe(true);
            await view.updateComplete;
            expect(root.querySelector('.pick-bar')).toBeNull();
            // Done clears the picks.
            chatSearch(store).close();
            selection(store).toggle(a!);
            await view.updateComplete;
            root.querySelector<HTMLButtonElement>('header .pick-done')!.click();
            expect(selection(store).count).toBe(0);
            await done();
        } finally {
            window.matchMedia = real;
        }
    });

    it('opens the selection\'s menu on a right click on the feed\'s empty space while messages are picked (#93)', async () => {
        const { store, view, rowOf, done } = await page();
        const scroll = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
        const emptyClick = () => {
            const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 70, clientY: 80 });
            // The desktop shell has cancelled it in the capture phase by now (empty-space.ts).
            e.preventDefault();
            scroll.dispatchEvent(e);
        };
        // Nothing picked: the empty space still opens nothing.
        emptyClick();
        expect(store.ui.state.menu).toBeFalsy();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        const [a, b] = HISTORY[PAVEL]!;
        selection(store).toggle(a!);
        selection(store).toggle(b!);
        await view.updateComplete;
        emptyClick();
        const menu = store.ui.state.menu!;
        expect(menu).toBeTruthy();
        expect([menu.x, menu.y]).toEqual([70, 80]);
        const labels = menu.items.map((i) => i.label);
        expect(labels.slice(0, 2)).toEqual(['Copy', 'Forward…']);
        expect(labels.at(-1)).toBe('Clear selection');
        // The bar's own actions, no more and no fewer.
        const bar = [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('header button.tool')].map((x) => x.title);
        expect([...labels].sort()).toEqual([...bar].sort());
        expect(menu.items.find((i) => i.label === 'Clear selection')!.separator).toBe(true);
        menu.items.find((i) => i.label === 'Copy')!.run();
        expect(copied).toHaveLength(1);
        expect(selection(store).count).toBe(0);
        // One picked: the one-message actions too; Clear selection ends it.
        store.ui.closeMenu();
        selection(store).toggle(a!);
        await view.updateComplete;
        emptyClick();
        const one = store.ui.state.menu!.items.map((i) => i.label);
        expect(one.slice(0, 2)).toEqual(['Copy', 'Forward…']);
        expect(one).toContain('View XML');
        expect(one.at(-1)).toBe('Clear selection');
        store.ui.state.menu!.items.at(-1)!.run();
        expect(selection(store).count).toBe(0);
        // A right click on a bubble is still the message's own menu.
        store.ui.closeMenu();
        selection(store).toggle(a!);
        await view.updateComplete;
        rightClick(rowOf(a!.timestamp));
        // (the row is picked, so its own menu has no Select)
        const own = store.ui.state.menu!.items.map((i) => i.label);
        expect(own).toContain('Reply');
        expect(own).not.toContain('Clear selection');
        expect(own).not.toContain('Select');
        await done();
    });

    // The user, 2026-11-01: the two gestures swapped -- a tap is the OMEMO keys window, a right click or a
    // long press the selector.
    it('draws the padlock once the chat\'s state is known; a tap opens the OMEMO keys window, no menu', async () => {
        const { store, view, frames, done } = await page();
        await settle();
        await view.updateComplete;
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        expect(lock).not.toBeNull();
        // Before the call button, in the header (the user, 2026-10-10).
        expect(lock.nextElementSibling?.getAttribute('title')).toBe('Call');
        // Pavel announces OMEMO devices in the mock: encrypted by default, a closed lock, not a shield.
        expect(lock.classList.contains('lock--off')).toBe(false);
        expect(lock.querySelector('svg')!.dataset.icon).toBe('lock');
        expect(lock.querySelector('svg.shield')).toBeNull();
        expect(lock.getAttribute('title')).toMatch(/; click for the OMEMO keys, right-click to choose the encryption$/);
        expect(lock.getAttribute('aria-haspopup')).toBe('dialog');
        lock.click();
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
        expect(frames('omemo', 'set_mode')).toEqual([]);
        await done();
    });

    it("opens the chat's Encryption information from an untrusted sender's padlock", async () => {
        const { store, view, done } = await page();
        await settle();
        await view.updateComplete;
        const row = view.shadowRoot!.querySelector('aim-message-row')!;
        row.dispatchEvent(new CustomEvent('open-encryption', { detail: { ts: 1 }, bubbles: true, composed: true }));
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
        await done();
    });

    it('draws the shield\'s trust menu from the chat\'s list: Trust and Refuse for an undecided key, only the state for a verified one', async () => {
        const { store, view, frames, done } = await page();
        await settle();
        await view.updateComplete;
        const row = view.shadowRoot!.querySelector('aim-message-row')!;
        const ask = (fingerprint: string, trustable: boolean) =>
            row.dispatchEvent(
                new CustomEvent('shield-menu', { detail: { ts: 1, fingerprint, title: 'T', trustable, x: 5, y: 6 }, bubbles: true, composed: true }),
            );
        // The mock's Pavel: 993311 undecided, 1837462 verified.
        const undecided = '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211';
        const verified = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
        ask(undecided, true);
        let menu = store.ui.state.menu!;
        expect(menu.title).toBe('T');
        expect(menu.subtitle).toBe('05ffeedd ccbbaa99 88776655 44332211 00ffeedd ccbbaa99 88776655 44332211');
        expect(menu.items.map((i) => [i.label, i.icon])).toEqual([
            ['Trust this key', 'shieldCheck'],
            ['Refuse this key', 'shieldCross'],
            ['Encryption information', 'info'],
        ]);
        menu.items[0]!.run();
        await settle();
        expect(frames('omemo', 'trust')).toEqual([expect.objectContaining({ acc: ACC, jid: PAVEL, device: 993311, state: 'trusted' })]);
        ask(verified, false);
        menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.label)).toEqual(['Encryption information']);
        // The row's word is not enough: a verified key in the list is offered nothing, whatever the row said.
        ask(verified, true);
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Encryption information']);
        store.ui.state.menu!.items[0]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
        await done();
    });

    it("Saved messages' Disable encryption? speaks of no other person (issue #252 K22)", async () => {
        const { store, view, overlays, done } = await page();
        await settle();
        // Pavel's row made the chat with oneself (the mock lists none): what the view is handed for Saved messages.
        const self = { ...view.chat!, jid: ACC, name: '', self: 1 };
        view.chat = self;
        store.subscribe(() => (view.chat = self));
        await view.updateComplete;
        // Its OMEMO state asked for and come back.
        await settle();
        view.requestUpdate();
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, clientX: 1, clientY: 2 }));
        store.ui.state.menu!.items.find((i) => i.label === 'No encryption')!.run();
        await settle();
        await overlays.updateComplete;
        const dlg = overlays.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        expect(dlg.querySelector('p')!.textContent).toBe('Messages to yourself will be readable by the servers they pass through.');
        await done();
    });

    it('switches between OMEMO and No encryption from the right-click selector, off only after the confirm', async () => {
        const { store, view, overlays, frames, done } = await page();
        await settle();
        await view.updateComplete;
        const lock = () => view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        const items = () => store.ui.state.menu!.items;
        const hold = () => lock().dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, clientX: 1, clientY: 2 }));
        hold();
        // Two radio choices and the secret chats Pavel can take (his devices
        // announce OTR):
        // no title, no window, no versions.
        expect(store.ui.state.menu!.title).toBeUndefined();
        expect(items().map((i) => [i.label, i.checked, i.toggle, i.icon, !!i.separator])).toEqual([
            ['OMEMO', true, undefined, 'lock', false],
            ['No encryption', false, undefined, 'lockOpen', false],
            ['Start secret chat (OTR)…', undefined, undefined, 'lock', true],
        ]);
        // OMEMO again: nothing sent.
        items()[0]!.run();
        expect(frames('omemo', 'set_enabled')).toEqual([]);

        // No encryption asks first.
        hold();
        items()[1]!.run();
        await settle();
        await overlays.updateComplete;
        const dlg = overlays.shadowRoot!.querySelector<HTMLElement>('.dialog')!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await settle();
        await view.updateComplete;
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: PAVEL, value: 0 }]);
        expect(lock().classList.contains('lock--off')).toBe(true);
        expect(lock().querySelector('svg')!.dataset.icon).toBe('lockOpen');
        // Off: No encryption checked; OMEMO turns it on at once, the mode left alone.
        hold();
        expect(items().map((i) => [i.label, i.checked])).toEqual([
            ['OMEMO', false],
            ['No encryption', true],
            ['Start secret chat (OTR)…', undefined],
        ]);
        items()[0]!.run();
        await settle();
        expect(frames('omemo', 'set_enabled').at(-1)).toEqual({ acc: ACC, jid: PAVEL, value: 1 });
        expect(frames('omemo', 'set_mode')).toEqual([]);
        await done();
    });

    // The user, 2026-11-04: "just 'not end to end encrypted'", no OMEMO
    // where there is none, no Encryption information, the secret chats.
    it('says only "Not end-to-end encrypted" for a contact without OMEMO, with the secret chats they can take', async () => {
        const { store, view, event, done } = await page();
        await settle();
        // What tacky says of a peer that announces no OMEMO device.
        event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' } });
        await view.updateComplete;
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        expect(lock.getAttribute('title')).toBe('Not end-to-end encrypted');
        lock.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Not end-to-end encrypted');
        expect(menu.subtitle).toBeUndefined();
        expect(menu.items.map((i) => [i.label, !!i.disabled])).toEqual([['Start secret chat (OTR)…', false]]);
        // The why is still the window's, on a right click.
        lock.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, clientX: 1, clientY: 2 }));
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
        await done();
    });

    it('opens the line alone for a contact with no OMEMO and no secret chat', async () => {
        const { store, view, event, done } = await page();
        await settle();
        const row = store.state.chats.find((c) => c.jid === PAVEL)!;
        Object.assign(row, { otr_capable: false, otr_tagged: false });
        event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' } });
        await view.updateComplete;
        view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!.click();
        expect(store.ui.state.menu).toMatchObject({ title: 'Not end-to-end encrypted', titleOnly: true, items: [] });
        await done();
    });

    // The user, 2026-10-25, deciding against faking OMEMO through gateways: "yes, let's say about it".
    it('draws a Telegram chat\'s padlock open, "Not encrypted", with no encryption switch and no red rows', async () => {
        const { store, view, frames, done } = await page(TELEGRAM_PEER);
        await settle();
        await settle();
        await view.updateComplete;
        // The mock's server lists no gateway here until asked: the domain's disco info said.
        expect(frames('disco', 'info')).toContainEqual({ acc: ACC, jid: 'telegram.example.org' });
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        expect(lock.classList.contains('lock--off')).toBe(true);
        expect(lock.querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(lock.getAttribute('title')).toBe('Not end-to-end encrypted');
        lock.click();
        // One line and the Telegram secret chat her gateway relays (the user, 2026-11-04).
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Not end-to-end encrypted');
        expect(menu.subtitle).toBeUndefined();
        expect(menu.items.map((i) => [i.label, !!i.disabled])).toEqual([['Start secret chat…', false]]);
        store.ui.closeMenu();
        // The gateway's why lives in the window, a right click away.
        lock.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, clientX: 1, clientY: 2 }));
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: TELEGRAM_PEER } });
        store.ui.close();
        // Nothing switched it on, and nothing reads red.
        expect(frames('omemo', 'set_enabled').filter((a) => a.value)).toEqual([]);
        const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as AimMessageRow[];
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.some((r) => r.exposed)).toBe(false);
        // The starter starts her gateway's secret chat.
        menu.items[0]!.run();
        await settle();
        expect(frames('mtproto', 'start')).toEqual([{ acc: ACC, jid: TELEGRAM_PEER }]);
        await done();
    });

    // #60 (bmt: "After unlinking Telegram, all messages in the chat with the Telegram gateway are shown as red
    // bubbles marked "Not encrypted""): the gateway's own chat is known by its disco identity, linked or not.
    it('draws the chat with the gateway itself as no end-to-end chat, its lines never red, even with libtacky on', async () => {
        const GW = 'telegram.example.org';
        const saved = HISTORY[GW];
        const peerChat = CHATS.find((c) => c.jid === TELEGRAM_PEER)!;
        CHATS.push({ ...peerChat, jid: GW, name: 'Telegram', subscription: 'none', last_message: undefined } as (typeof CHATS)[number]);
        HISTORY[GW] = [
            { ...HISTORY[TELEGRAM_PEER]![0]!, timestamp: Date.now() * 1000 - 3_600_000_000, from_jid: GW, nick: '', content: { type: 'text', body: 'Telegram account unlinked.' } } as Message,
        ];
        try {
            const { view, frames, event, done } = await page(GW);
            // What libtacky says with no OMEMO list from the gateway on record: on by default.
            event('omemo', 'ChatState', { acc: ACC, jid: GW, state: { jid: GW, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default', profiles: [], legacy_jids: [] } });
            await settle();
            await settle();
            await view.updateComplete;
            expect(frames('disco', 'info')).toContainEqual({ acc: ACC, jid: GW });
            const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
            expect(lock.classList.contains('lock--off')).toBe(true);
            expect(lock.getAttribute('title')).toBe('Not end-to-end encrypted');
            // libtacky switched off to match, never on.
            expect(frames('omemo', 'set_enabled')).toContainEqual({ acc: ACC, jid: GW, value: 0 });
            expect(frames('omemo', 'set_enabled').filter((a) => a.value)).toEqual([]);
            const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as AimMessageRow[];
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.some((r) => r.exposed)).toBe(false);
            await done();
        } finally {
            if (saved) HISTORY[GW] = saved;
            else delete HISTORY[GW];
            CHATS.splice(CHATS.findIndex((c) => c.jid === GW), 1);
        }
    });

    // The reader of 0.11-rc1, N1: a contact whose device lists were still out was drawn as encrypted, and the line
    // written then went in the clear by itself once they turned out to have none.
    it('claims nothing while the contact\'s devices are looked for: no padlock, no shield on the waiting line; then what is so', async () => {
        const { store, view, frames, event, done } = await page();
        const state = async (over: Record<string, JsonValue>) => {
            event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { jid: PAVEL, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default', profiles: [], legacy_jids: [], ...over } });
            await settle();
            await view.updateComplete;
        };
        const own = store.state.messages.find((m) => m.is_outgoing && m.content?.type === 'text')!;
        const row = async (encryption = 'omemo', server_status = 'pending') => {
            view.messages = [{ ...own, encryption, server_status } as Message];
            await view.updateComplete;
            const r = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
            await r.updateComplete;
            return [!!r.shadowRoot!.querySelector('.meta .omemo'), r.exposed];
        };
        const lock = () => view.shadowRoot!.querySelector<HTMLElement>('header .tools .lock');
        const key = () => view.shadowRoot!.querySelector<HTMLElement>('header .tools .looking');
        await state({});
        expect(lock()).toBeNull();
        expect(key()!.getAttribute('title')).toBe('Encryption not known yet');
        expect(await row()).toEqual([false, false]);
        // Either way can still be chosen, neither being in force.
        key()!.click();
        const items = store.ui.state.menu!.items;
        expect(items.filter((i) => i.label === 'OMEMO' || i.label === 'No encryption').map((i) => i.checked)).toEqual([false, false]);
        expect(items.at(-1)!.label).toBe('Encryption information');
        items.find((i) => i.label === 'OMEMO')!.run!();
        await settle();
        await view.updateComplete;
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: PAVEL, value: 1 }]);
        // The person's choice: closed, devices known or not.
        await state({ explicit: true, reason: 'explicit' });
        expect(lock()!.classList.contains('lock--off')).toBe(false);
        expect(await row()).toEqual([true, false]);
        await state({ enabled: false, peer_supports: 'no', reason: 'peer_unsupported' });
        expect([key(), lock()!.classList.contains('lock--off')]).toEqual([null, true]);
        await state({ peer_supports: 'yes', profiles: ['v2'] });
        expect([key(), lock()!.classList.contains('lock--off')]).toEqual([null, false]);
        expect(await row()).toEqual([true, false]);
        await done();
    });

    // libtacky 1.5 reads the lists of a contact without OMEMO once more as the first line is written (<Enabled> ahead of <ChatState>, the order before: chat-state.test.ts).
    it.each([
        [false, ['open', 'key', 'open']],
        [true, ['open', 'key', 'closed']],
    ])('a first line to a contact who had no OMEMO: neither open nor closed while asked once more, the card in its place (has it by then: %s)', async (device, steps) => {
        const { store, view, backend, event, done } = await page();
        const own = store.state.messages.find((m) => m.is_outgoing && m.content?.type === 'text')!;
        const waiting = { ...own, encryption: 'omemo', server_status: 'pending' } as Message;
        Object.assign(store.state, { messages: [] });
        view.messages = [];
        store.state.chats.find((c) => c.jid === PAVEL)!.last_message = waiting;
        event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { jid: PAVEL, enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported', profiles: [], legacy_jids: [] } });
        await settle();
        await view.updateComplete;
        const seen: string[] = [];
        const cards: string[] = [];
        const note = () => {
            const b = view.shadowRoot!.querySelector('header .tools .lock, header .tools .looking');
            const now = !b ? 'none' : b.classList.contains('looking') ? 'key' : b.classList.contains('lock--off') ? 'open' : 'closed';
            if (seen.at(-1) !== now) seen.push(now);
            const card = view.shadowRoot!.querySelector('.plain-card .text')?.textContent ?? '';
            if (cards.at(-1) !== card) cards.push(card);
        };
        const { updated } = view as unknown as { updated(...a: unknown[]): void };
        (view as unknown as { updated(...a: unknown[]): void }).updated = function (this: AimChatView, ...a: unknown[]) {
            updated.apply(this, a);
            note();
        };
        note();
        const asked = vi.spyOn(store.ui, 'confirm');
        // Each event drawn by itself, as the wire brings them.
        const emit = backend.on('omemo', 'Enabled', () => (view as unknown as { performUpdate(): void }).performUpdate());
        Object.assign(store.state, { messages: [waiting] });
        view.messages = [waiting];
        await backend.request('mock', 'omemoAskedAgain', { jid: PAVEL, ms: 200, device });
        await settle();
        await view.updateComplete;
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.meta .omemo')).toBeNull();
        expect(row.exposed).toBe(false);
        await vi.waitFor(() => expect(seen).toHaveLength(3), { timeout: 3000 });
        expect(seen).toEqual(steps);
        const plain = 'Messages in this chat are not end-to-end encrypted';
        expect(cards).toEqual([plain, 'Encryption not known yet', device ? '' : plain]);
        expect(asked).not.toHaveBeenCalled();
        emit();
        await done();
    });

    it('draws a chat last written in the clear as "Not encrypted" while the contact\'s devices are looked for, and lets that be chosen', async () => {
        const { store, view, frames, event, done } = await page();
        const clear = store.state.messages.filter((m) => m.content?.type === 'text').slice(-2).map((m) => ({ ...m, encryption: '', server_status: m.is_outgoing ? 'sent' : m.server_status }) as Message);
        Object.assign(store.state, { messages: clear });
        event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { jid: PAVEL, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default', profiles: [], legacy_jids: [] } });
        view.messages = clear;
        view.requestUpdate();
        await view.updateComplete;
        const tools = view.shadowRoot!.querySelector('header .tools')!;
        expect(tools.querySelector('.looking')).toBeNull();
        expect(tools.querySelector('.lock')!.classList.contains('lock--off')).toBe(true);
        tools.querySelector('.lock')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const none = store.ui.state.menu!.items.find((i) => i.label === 'No encryption')!;
        expect(none.checked).toBe(true);
        // For good, on every device: asked, as with nothing known; a contact's one clear line does not take the question away.
        const asked = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        none.run!();
        await settle();
        expect(asked).toHaveBeenCalledTimes(1);
        expect(frames('omemo', 'set_enabled')).toEqual([]);
        asked.mockResolvedValue(true);
        none.run!();
        await settle();
        expect(frames('omemo', 'set_enabled')).toEqual([{ acc: ACC, jid: PAVEL, value: 0 }]);
        await done();
    });

    it('blinks nothing in the padlock\'s place in a chat whose keys are known: the closed padlock is the first thing drawn there', async () => {
        const seen: string[] = [];
        const proto = customElements.get('aim-chat-view')!.prototype as { updated(...x: unknown[]): void };
        const drawn = proto.updated;
        proto.updated = function (this: AimChatView, ...a: unknown[]) {
            drawn.apply(this, a);
            if (this.chat?.jid !== PAVEL) return;
            // Only a header with its tools drawn tells.
            if (!this.shadowRoot!.querySelector('header .tools')) return;
            const b = this.shadowRoot!.querySelector('header .tools .lock, header .tools .looking');
            seen.push(!b ? '' : b.classList.contains('looking') ? 'key' : b.classList.contains('lock--off') ? 'open' : 'closed');
        } as typeof proto.updated;
        const { store, view, event, done } = await page();
        await settle();
        await view.updateComplete;
        // Another chat and back, and a new connection.
        await store.openChat('reed@example.net');
        await settle();
        await store.openChat(PAVEL);
        await settle();
        // A start's order: drawn from the store, then the account comes up and everything is asked anew, slowly.
        const from = seen.length;
        const ask = store.api.omemoChatState.bind(store.api);
        let open_: () => void = () => undefined;
        vi.spyOn(store.api, 'omemoChatState').mockImplementation(async (a, j) => (await new Promise<void>((r) => (open_ = r)), ask(a, j)));
        event('conn', 'State', { acc: ACC, state: 'disconnected' });
        event('conn', 'State', { acc: ACC, state: 'connected' });
        await settle();
        await view.updateComplete;
        event('search', 'Services', { acc: ACC, services: [] });
        await settle();
        open_();
        await settle();
        await view.updateComplete;
        proto.updated = drawn;
        expect([...new Set(seen.filter(Boolean))]).toEqual(['closed']);
        // Once drawn, nothing never comes back.
        expect(seen.length).toBeGreaterThan(from);
        expect(seen.slice(from)).not.toContain('');
        await done();
    });

    it('opens the selector on a long press, the click that ends it opening nothing more; a short tap is the window', async () => {
        const { store, view, done } = await page();
        await settle();
        await view.updateComplete;
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        vi.useFakeTimers();
        try {
            lock.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 3, clientY: 4 }));
            vi.advanceTimersByTime(600);
            expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['OMEMO', 'No encryption', 'Start secret chat (OTR)…']);
            store.ui.closeMenu();
            // The engine's own context menu and the click that end the press open nothing more.
            lock.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
            lock.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
            lock.click();
            expect(store.ui.state.sheets).toHaveLength(0);
            expect(store.ui.state.menu).toBeNull();
            // A short tap is the window.
            lock.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
            vi.advanceTimersByTime(100);
            lock.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
            lock.click();
            expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
            expect(store.ui.state.menu).toBeNull();
        } finally {
            vi.useRealTimers();
        }
        await done();
    });

    it('keeps a chat that cannot be encrypted as it was: a tap says why, a right click opens the window', async () => {
        const { store, view, event, done } = await page();
        await settle();
        event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' } });
        await view.updateComplete;
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock')!;
        expect(lock.getAttribute('aria-haspopup')).toBe('menu');
        lock.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PAVEL } });
        await done();
    });

    // The user, 2026-10-13: "Message in this chat are not encrypted" should be the same style as keys
    // review - but Encryption information ... its useless here. maybe even allow to close it and
    // remember it locally".
    it('says "Messages in this chat are not end-to-end encrypted" in a card over the feed while the chat is not encrypted, closed for the chat on this device', async () => {
        localStorage.removeItem('anotherim.plainNotice.closed');
        const { store, view, done } = await page();
        await settle();
        await view.updateComplete;
        const card = () => view.shadowRoot!.querySelector<HTMLElement>('.tops > .plain-card');
        // Pavel announces OMEMO devices in the mock: encrypted, no card.
        expect(card()).toBeNull();
        store.api.omemoSetEnabled(ACC, PAVEL, false);
        await settle();
        await view.updateComplete;
        expect(card()!.querySelector('.text')!.textContent).toBe('Messages in this chat are not end-to-end encrypted');
        // No way to Encryption information here: the padlock has it.
        expect(card()!.querySelector('button.link')).toBeNull();
        expect(view.shadowRoot!.querySelector('header .lock')!.classList.contains('lock--off')).toBe(true);
        // Laid over the feed, as the keys-to-review card: it moves nothing.
        expect(getComputedStyle(card()!.parentElement!).position).toBe('absolute');
        card()!.querySelector<HTMLButtonElement>('.close')!.click();
        await view.updateComplete;
        expect(card()).toBeNull();
        expect(JSON.parse(localStorage.getItem('anotherim.plainNotice.closed')!)).toEqual([`${ACC} ${PAVEL}`]);
        // Encrypted and back in the clear: still closed for this chat.
        store.api.omemoSetEnabled(ACC, PAVEL, true);
        await settle();
        store.api.omemoSetEnabled(ACC, PAVEL, false);
        await settle();
        await view.updateComplete;
        expect(card()).toBeNull();
        localStorage.removeItem('anotherim.plainNotice.closed');
        await done();
    });

    // The user, 2026-10-25: the card "be closable, but have no idea only with transports or in any
    // chat" -- in any chat without OMEMO, then, and through a gateway in the gateway's words.
    it('says "Not end-to-end encrypted: through the Telegram gateway" in a Telegram chat, closed for the chat on this device', async () => {
        localStorage.removeItem('anotherim.plainNotice.closed');
        const { view, done } = await page(TELEGRAM_PEER);
        await settle();
        await settle();
        await view.updateComplete;
        const card = () => view.shadowRoot!.querySelector<HTMLElement>('.tops > .plain-card');
        expect(card()!.querySelector('.text')!.textContent).toBe('Not end-to-end encrypted: through the Telegram gateway');
        expect(card()!.querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(card()!.querySelector('button.link')).toBeNull();
        card()!.querySelector<HTMLButtonElement>('.close')!.click();
        await view.updateComplete;
        expect(card()).toBeNull();
        expect(JSON.parse(localStorage.getItem('anotherim.plainNotice.closed')!)).toEqual([`${ACC} ${TELEGRAM_PEER}`]);
        localStorage.removeItem('anotherim.plainNotice.closed');
        await done();
    });

    it('draws the room\'s padlock from its OMEMO status (muc-omemo.test.ts has the rest)', async () => {
        const { view, done } = await page(ROOM);
        // No padlock until the room's OMEMO state is read (#lockOn null).
        const lock = await vi.waitFor(() => {
            const l = view.shadowRoot!.querySelector('header .lock');
            if (!l) throw new Error('no padlock yet');
            return l;
        }, WAIT);
        // The mock's room is members-only and non-anonymous: encrypted by default.
        expect(lock.classList.contains('lock--off')).toBe(false);
        expect(view.shadowRoot!.querySelector('.plain-notice, .plain-card')).toBeNull();
        await done();
    });

    it('says in the chat when a call could not be started', async () => {
        const { store, view, done } = await page();
        vi.spyOn(store.api, 'callsStart').mockRejectedValue(new Error('peer has no audio'));
        store.startCall(PAVEL);
        await settle();
        await view.updateComplete;
        const notice = view.shadowRoot!.querySelector('aim-call-notice')!;
        await notice.updateComplete;
        expect(notice.shadowRoot!.textContent).toContain('peer has no audio');
        await done();
    });

    it('forwards from the picker to the chat ticked', async () => {
        const { store, view, overlays, frames, done } = await page();
        store.ui.open('forward', { acc: ACC, chat: PAVEL, messageKey: mockId(theirs.timestamp) });
        await overlays.updateComplete;
        const sheet = overlays.shadowRoot!.querySelector('aim-chat-picker')!;
        await sheet.updateComplete;
        const targets = [...sheet.shadowRoot!.querySelectorAll<HTMLButtonElement>('.picker-row')];
        // The chat with oneself first, then every chat but the one the message is in.
        // The picker also lists the roster's Reed, who has no chat yet, under
        // Contacts, and not a secret chat, Telegram's or OTR's, which takes no forward.
        expect(targets).toHaveLength(CHATS.filter((c) => c.kind !== 'mtproto' && c.kind !== 'secret').length + 1);
        expect(targets[0]!.dataset.jid).toBe(ACC);
        expect(targets.map((b) => b.dataset.jid)).not.toContain(PAVEL);
        const first = CHATS.find((c) => c.jid !== PAVEL)!.jid;
        targets.find((b) => b.dataset.jid === first)!.click();
        await sheet.updateComplete;
        expect(frames('message', 'forward')).toEqual([]);
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.picker-action')!.click();
        // One chat: it opens with the forward over its composer, waiting for a comment.
        expect(frames('message', 'forward')).toEqual([]);
        expect(store.ui.state.sheets).toHaveLength(0);
        await settle();
        expect(store.state.openChat).toBe(first);
        await view.updateComplete;
        const composer = view.shadowRoot!.querySelector('aim-composer')!;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner.forward')).not.toBeNull();
        // The cross drops it, and one held again in the open chat is drawn at once.
        const held = drafts(store).get(ACC, first).forward!;
        composer.shadowRoot!.querySelector<HTMLButtonElement>('.banner .x')!.click();
        await view.updateComplete;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner')).toBeNull();
        drafts(store).forward(ACC, first, held.chat, held.keys, held);
        await view.updateComplete;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.banner.forward')).not.toBeNull();
        // Send with the field empty sends the forward alone.
        composer.shadowRoot!.querySelector<HTMLFormElement>('form')!.requestSubmit();
        expect(frames('message', 'forward')).toEqual([{ acc: ACC, chat: PAVEL, id: mockId(theirs.timestamp), to: first }]);
        await done();
    });

    it('shows the stored stanza, or says there is none', async () => {
        const { store, overlays, done } = await page();
        const deleted = HISTORY[PAVEL]!.find((m) => m.retracted)!;
        store.ui.open('message-xml', { acc: ACC, chat: PAVEL, timestamp: deleted.timestamp });
        await overlays.updateComplete;
        await settle();
        const xml = overlays.shadowRoot!.querySelector('aim-message-xml')!;
        await xml.updateComplete;
        expect(xml.shadowRoot!.textContent).toContain('No stanza recorded for this message.');
        await done();
    });
});

describe('<aim-chat-view> opening a chat', () => {
    const focused = (view: AimChatView) => {
        const c = view.shadowRoot!.querySelector('aim-composer');
        return !!c && view.shadowRoot!.activeElement === c && c.shadowRoot!.activeElement?.tagName === 'TEXTAREA';
    };

    it('puts the caret in the composer at once, again on a switch, and not at phone width', async () => {
        const { store, view, done } = await page();
        await settle();
        expect(focused(view)).toBe(true);
        (document.activeElement as HTMLElement | null)?.blur();
        view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!.blur();
        expect(focused(view)).toBe(false);
        await store.openChat(ROOM);
        await settle();
        expect(view.chat?.jid).toBe(ROOM);
        expect(focused(view)).toBe(true);
        // A phone: the keyboard would come up over the chat just opened.
        view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!.blur();
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 480;
        try {
            await store.openChat(PAVEL);
            await settle();
            expect(view.chat?.jid).toBe(PAVEL);
            expect(focused(view)).toBe(false);
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
        }
        await done();
    });

    // The user, 2026-10-30: "keyboard popping up in scrolled chats". A touch
    // screen with no mouse -- a tablet, a phone on its side, a foldable --
    // is wider than the phone rule's 600px, and focusing the field there
    // raises the keyboard just the same.
    it('puts no caret in the field uninvited on a wide touch screen: not on opening, a feed tap, a menu closing, a reply pending, nor the window coming back', async () => {
        const real = window.matchMedia;
        window.matchMedia = ((q: string) =>
            ({ matches: /pointer:\s*coarse/.test(q) && !/any-pointer/.test(q), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 900;
        try {
            const { store, view, done } = await page();
            await settle();
            expect(focused(view)).toBe(false);
            // A tap on the feed (its click) and a menu coming and going.
            view.shadowRoot!.querySelector('.scroll')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 1 }));
            await settle();
            expect(focused(view)).toBe(false);
            store.ui.menu({ x: 0, y: 0, items: [{ label: 'x', run: () => undefined }] });
            await settle();
            store.ui.closeMenu();
            await settle();
            expect(focused(view)).toBe(false);
            // The window coming back after the field had the caret (the keyboard put down by Back meanwhile).
            const area = view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
            area.focus();
            window.dispatchEvent(new Event('blur'));
            area.blur();
            window.dispatchEvent(new Event('focus'));
            await settle();
            expect(focused(view)).toBe(false);
            // A chat opened again with a reply pending in it.
            const m = store.state.messages.find((x) => !x.is_outgoing && !x.retracted)!;
            drafts(store).replyTo(ACC, PAVEL, m);
            await settle();
            area.blur();
            await store.openChat(ROOM);
            await settle();
            await store.openChat(PAVEL);
            await settle();
            expect(focused(view)).toBe(false);
            drafts(store).cancelReply(ACC, PAVEL);
            await done();
        } finally {
            window.matchMedia = real;
            (window as { innerWidth: number }).innerWidth = width;
        }
    });

    // The 2026-10-30 audit, M1: a tablet in a keyboard cover or a phone with
    // a Bluetooth keyboard raises no on-screen keyboard, and its keys after
    // a chat switch went nowhere. A key only a physical keyboard sends gives
    // the caret rules back, at any width; an on-screen keyboard's IME key
    // takes them away again.
    it('puts the caret in the field on a touch screen once a physical keyboard was seen, at any width, and stops again on an on-screen keyboard', async () => {
        const real = window.matchMedia;
        window.matchMedia = ((q: string) =>
            ({ matches: /pointer:\s*coarse/.test(q) && !/any-pointer/.test(q), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
        const width = window.innerWidth;
        const unwatch = watchKeyboard(window);
        const key = (init: KeyboardEventInit & { keyCode?: number }) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
        try {
            for (const w of [900, 380]) {
                (window as { innerWidth: number }).innerWidth = w;
                resetKeyboard();
                const { store, view, done } = await page();
                await settle();
                expect(focused(view)).toBe(false);
                // A Tab from the cover's keys.
                key({ key: 'Tab', keyCode: 9 });
                await store.openChat(ROOM);
                await settle();
                await store.openChat(PAVEL);
                await settle();
                expect(focused(view)).toBe(true);
                // The on-screen keyboard after all: its characters come as the IME key.
                key({ key: 'Unidentified', keyCode: 229 });
                (view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea') as HTMLTextAreaElement).blur();
                await store.openChat(ROOM);
                await settle();
                await store.openChat(PAVEL);
                await settle();
                expect(focused(view)).toBe(false);
                await done();
            }
        } finally {
            unwatch();
            resetKeyboard();
            window.matchMedia = real;
            (window as { innerWidth: number }).innerWidth = width;
        }
    });

    // The 2026-10-30 audit, M2: the empty-space rule swallows a finger's tap
    // only where it is marked quiet, and the feed's scroller is the place.
    it('marks the feed’s scroller as the background where a finger’s tap is no click', async () => {
        const { view, done } = await page();
        await settle();
        expect(view.shadowRoot!.querySelector('.scroll')!.hasAttribute('data-quiet-taps')).toBe(true);
        await done();
    });

    // The user, 2026-10-13: "focus on inputbar. then click on omemo. exit omemo. focus lost. same for
    // gallery etc. we should always preserve focus on input bar except rare cases such as selections".
    it('gives the caret back to the field when a sheet or a menu closes, and after a button clicked with the pointer', async () => {
        const { store, view, done } = await page();
        await settle();
        const blur = () => {
            (document.activeElement as HTMLElement | null)?.blur();
            view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!.blur();
        };
        expect(focused(view)).toBe(true);
        store.ui.open('encryption-info', { acc: ACC, jid: PAVEL });
        await settle();
        blur();
        store.ui.close();
        await settle();
        expect(focused(view)).toBe(true);
        // A menu too.
        blur();
        store.ui.menu({ x: 0, y: 0, items: [{ label: 'x', run: () => undefined }] });
        await settle();
        store.ui.closeMenu();
        await settle();
        expect(focused(view)).toBe(true);
        // A header button that opens nothing, clicked with the pointer; not one worked from the keyboard.
        blur();
        const people = document.createElement('button');
        view.shadowRoot!.querySelector('header .tools')!.append(people);
        people.focus();
        people.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 1 }));
        await settle();
        expect(focused(view)).toBe(true);
        people.focus();
        people.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 0 }));
        await settle();
        expect(focused(view)).toBe(false);
        people.remove();
        await done();
    });

    it('leaves the caret where it is while messages are selected, or a field elsewhere has it', async () => {
        const { store, view, done } = await page();
        await settle();
        const blur = () => view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!.blur();
        const first = store.state.messages[0]!;
        selection(store).toggle(first);
        blur();
        store.ui.open('encryption-info', { acc: ACC, jid: PAVEL });
        await settle();
        store.ui.close();
        await settle();
        expect(focused(view)).toBe(false);
        selection(store).clear();
        // Another field took the caret meanwhile: it keeps it.
        const other = document.createElement('input');
        document.body.append(other);
        store.ui.open('encryption-info', { acc: ACC, jid: PAVEL });
        await settle();
        store.ui.close();
        other.focus();
        await settle();
        expect(document.activeElement).toBe(other);
        other.remove();
        await done();
    });

    it('opens the contact info from the name in the header, and the room info for a room', async () => {
        const { store, view, done } = await page();
        // Popups: the pages as sheets (under Auto they are the column beside the chat, details-pane.test.ts).
        store.settings.set('dialog_mode', 'modal');
        const who = () => view.shadowRoot!.querySelector<HTMLButtonElement>('.who-button')!;
        // A contact's header has the devices popover, so no native tooltip
        // over it; the name stays for screen readers.
        expect(who().title).toBe('');
        expect(who().querySelector('.sr-only')?.textContent).toBe('Contact info');
        who().click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, jid: PAVEL } });
        // A second click puts it away (the user, 2026-11-03: "it does not close when we click again").
        who().click();
        expect(store.ui.state.sheets.some((s) => s.kind === 'contact-info')).toBe(false);
        await store.openChat(ROOM);
        await view.updateComplete;
        expect(who().title).toBe('Room info');
        who().click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-details', props: { acc: ACC, jid: ROOM } });
        // The room's history lands a moment later; let the view settle before the backend goes.
        await settle();
        await done();
    });

    it('has a People button for a room only, between the padlock and search, pressed while its people are up', async () => {
        // A window wide enough for Auto (state/dialogs.ts, 1100 px) to put them beside the chat.
        vi.stubGlobal('innerWidth', 1280);
        const { store, view, done } = await page();
        const tools = () => [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('header .tools .tool')];
        expect(view.shadowRoot!.querySelector('.tool.people')).toBeNull();
        await store.openChat(ROOM);
        await view.updateComplete;
        const people = view.shadowRoot!.querySelector<HTMLButtonElement>('.tool.people')!;
        expect(people.querySelector('.sr-only')!.textContent).toBe('People');
        const order = tools().map((b) => b.classList.contains('lock') ? 'lock' : b.classList.contains('people') ? 'people' : b.title);
        expect(order.indexOf('people')).toBe(order.indexOf('lock') + 1);
        expect(order.indexOf('people')).toBeLessThan(order.indexOf('Search this chat'));
        // A room opens with its members up on a wide window (happy-dom answers no media query; the width is stubbed).
        const d = details(store);
        expect(d.shown && d.panel).toBe('people');
        expect(people.getAttribute('aria-pressed')).toBe('true');
        people.click();
        await view.updateComplete;
        expect(d.shown).toBe(false);
        expect(view.shadowRoot!.querySelector('.tool.people')!.getAttribute('aria-pressed')).toBe('false');
        people.click();
        await view.updateComplete;
        expect(d.shown && d.panel).toBe('people');
        expect(view.shadowRoot!.querySelector('.tool.people')!.getAttribute('aria-pressed')).toBe('true');
        await settle();
        // With the members up the count stays beside the icon in the header
        // (the user, 2026-11-23: "move the counter back into the chat header").
        // Who is here now, each once (the owner, 2026-12-14): the mock room's six, not its absent members or subscribers.
        await vi.waitFor(() => expect(roomHeadcount(store).here(ACC, ROOM)).toBe(6), WAIT);
        await view.updateComplete;
        const button = view.shadowRoot!.querySelector<HTMLButtonElement>('.tool.people')!;
        expect(button.getAttribute('aria-pressed')).toBe('true');
        expect(button.querySelector('.people-count')!.textContent).toBe('6');
        expect(button.title).toBe('6 here');
        expect(button.querySelector('.sr-only')!.textContent).toBe('6 here');
        // A long press (a touch WebView's contextmenu) says the same as a toast.
        const toast = vi.spyOn(store.ui, 'toast');
        button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
        expect(toast).toHaveBeenCalledWith('6 here', 3000);
        toast.mockRestore();
        // Put away, the button still says how many beside the icon, in its
        // colour (the user, 2026-11-10), and keeps it when they come back.
        button.click();
        await view.updateComplete;
        const away = view.shadowRoot!.querySelector<HTMLButtonElement>('.tool.people')!;
        expect(away.getAttribute('aria-pressed')).toBe('false');
        expect(away.querySelector('.people-count')!.textContent).toBe('6');
        expect(away.title).toBe('6 here');
        away.click();
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('.tool.people')!.getAttribute('aria-pressed')).toBe('true');
        expect(view.shadowRoot!.querySelector('.tool.people .people-count')!.textContent).toBe('6');
        // With no subject, the line under the name says so, never a count.
        store.backend.notify('muc', 'subject', { acc: ACC, jid: ROOM, body: '' });
        await vi.waitFor(() => expect(roomHeadcount(store).about(ACC, ROOM)!.subject).toBe(''), WAIT);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('.room-line')!.textContent).toBe('No topic set');
        expect(view.shadowRoot!.querySelector('.tool.people .people-count')!.textContent).toBe('6');
        // Room details' pill gives the same number as the button.
        await import('../src/views/muc-details.js');
        const sheet = document.createElement('aim-muc-details') as HTMLElement & { store: Store; acc: string; jid: string; people: boolean; updateComplete: Promise<boolean> };
        Object.assign(sheet, { store, acc: ACC, jid: ROOM, people: false });
        document.body.appendChild(sheet);
        await vi.waitFor(() => expect(sheet.shadowRoot!.querySelector('.room-card .chip--count')?.textContent).toBe('6 here'), WAIT);
        sheet.remove();
        await done();
        vi.unstubAllGlobals();
    });

    it('lets the contact button take the whole header, with the app’s own title bar too, and leaves a strip to drag by', () => {
        // The user, 2026-10-12: "let to open contact info not only with
        // clicking on exact chat name but in whole header.. but we need to
        // leave few pixels for movement of window". The layout itself is
        // the WebKit smoke's (header csd); here, the rule that makes it.
        const text = [AimChatView.styles].flat(Infinity).map((s) => (s as { cssText?: string }).cssText ?? '').join('\n');
        const rule = /\.who-button \{([^}]*)\}/.exec(text)![1]!;
        expect(rule).toMatch(/flex: 1;/);
        expect(rule).not.toMatch(/--csd-flex/);
        // The header's 4px padding less this reach is the strip above and below.
        expect(rule).toMatch(/margin: -1px -6px;/);
    });

    /*
     * The paint budget (the note above chat-view's styles): a page's rows
     * carry no blurred shadow and no resting transform, the rows are
     * contained, and the scroller and the wallpaper are layers of their own.
     * Two hundred rows draw, which is four pages' worth.
     */
    it('draws two hundred rows within the paint budget', async () => {
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = ACC;
        view.chat = { jid: PAVEL, name: 'Pavel', groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [] };
        view.messages = Array.from({ length: 200 }, (_, i) => row({ timestamp: 1_700_000_000_000_000 + i * 60_000_000, is_outgoing: i % 3 === 0 }));
        await mount(view);
        await settle();
        expect(view.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(200);
        const rowCss = AimMessageRow.styles.map((s) => String((s as { cssText?: string }).cssText ?? '')).join('\n');
        expect(rowCss).not.toContain('--shadow-raised');
        expect(rowCss).toContain('contain: layout style');
        // The transform exists only under [swiping] or [settling].
        for (const m of rowCss.matchAll(/([^{}]*)\{[^{}]*transform: translateX/g)) expect(m[1]).toMatch(/\[(swiping|settling)\]/);
        const viewCss = AimChatView.styles.map((s) => String((s as { cssText?: string }).cssText ?? '')).join('\n');
        expect(viewCss).toMatch(/\.scroll \{[^}]*will-change: transform/);
        expect(viewCss).toMatch(/\.wallpaper \{[^}]*will-change: transform/);
        view.remove();
    });
});

describe('the chat wallpaper behind <aim-chat-view>', () => {
    // happy-dom has no canvas: a tile is a name for the ink it was drawn in.
    const drawn: string[] = [];
    beforeEach(() => {
        drawn.length = 0;
        setTileRenderer(async (ink, fill, scale) => {
            drawn.push(`${ink}@${scale}`);
            return `blob:tile-${ink.replace('#', '')}-${fill.replace('#', '')}-${scale}`;
        });
    });
    afterEach(() => {
        clearWallpaperImage();
        setWallpaperKind('pattern');
        setTileRenderer(null);
        document.documentElement.style.removeProperty('--chat-wallpaper-ink');
        document.documentElement.style.removeProperty('--chat-wallpaper-fill');
        document.body.replaceChildren();
    });

    it('is the pattern by default, follows the pick, and shows a picture as its own background', async () => {
        document.documentElement.style.setProperty('--chat-wallpaper-ink', '#2c6bed');
        document.documentElement.style.setProperty('--chat-wallpaper-fill', '#e8eefb');
        const view = await mount(document.createElement('aim-chat-view') as AimChatView);
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        // Under everything, in the blank state too, and the pattern is the
        // palette's own tile over its fill.
        expect(paper().getAttribute('data-kind')).toBe('pattern');
        expect(view.shadowRoot!.querySelector('.blank')).not.toBeNull();
        const css = (AimChatView.styles as unknown as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
        expect(css).toContain('var(--wallpaper-fill)');
        await settle();
        expect(paper().getAttribute('style')).toContain('blob:tile-2c6bed-e8eefb-1');

        setWallpaperKind('plain');
        await view.updateComplete;
        expect(paper().getAttribute('data-kind')).toBe('plain');
        expect(paper().getAttribute('style')).toBeNull();

        const url = 'data:image/jpeg;base64,/9j/4AAQ';
        await chooseWallpaperImage(new Blob(['x']), async () => url);
        await view.updateComplete;
        expect(paper().getAttribute('data-kind')).toBe('image');
        expect(paper().getAttribute('style')).toContain(url);

        // Off the picture, its URL leaves the page with it; the tile is back.
        setWallpaperKind('pattern');
        await view.updateComplete;
        expect(paper().getAttribute('data-kind')).toBe('pattern');
        expect(paper().getAttribute('style')).not.toContain(url);
        expect(paper().getAttribute('style')).toContain('blob:tile-2c6bed-e8eefb-1');
    });

    /*
     * The typing CPU (2026-11-05): in WebKitGTK's non-accelerated path a
     * masked, translucent wallpaper under the chat column was re-rendered on
     * every repaint there, three quarters of a keystroke's frame at 4K. The
     * pattern is a ready-tinted opaque tile now, a plain repeated
     * background, drawn once per palette and again when the palette changes;
     * the gradient under it is the plain kind's alone.
     */
    it('paints the pattern as a tile in the ink, with no mask, and draws it again when the ink changes', async () => {
        const css = (AimChatView.styles as unknown as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
        const rules = [...css.matchAll(/([^{}]*\.wallpaper[^{}]*)\{([^{}]*)\}/g)];
        expect(rules.length).toBeGreaterThan(0);
        for (const [, , body] of rules) expect(body).not.toMatch(/mask|opacity/);
        expect(css).not.toContain("[data-kind='pattern']::after");
        expect(css).toMatch(/\.wallpaper\[data-kind='plain'\] \{[^}]*linear-gradient/);
        expect(css).not.toMatch(/:host \{[^}]*linear-gradient/);
        expect(css).toMatch(/\.wallpaper\[data-kind='pattern'\] \{[^}]*background-size: 600px 600px;[^}]*background-repeat: repeat;/);

        document.documentElement.style.setProperty('--chat-wallpaper-fill', '#242424');
        document.documentElement.style.setProperty('--chat-wallpaper-ink', '#ffffff');
        const view = await mount(document.createElement('aim-chat-view') as AimChatView);
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        await settle();
        expect(paper().getAttribute('style')).toBe('background-image: url("blob:tile-ffffff-242424-1")');

        // A theme or an accent lands on <html>; the view follows it.
        document.documentElement.style.setProperty('--chat-wallpaper-ink', '#2c6bed');
        document.documentElement.style.setProperty('--chat-wallpaper-fill', '#e8eefb');
        await settle();
        expect(paper().getAttribute('style')).toBe('background-image: url("blob:tile-2c6bed-e8eefb-1")');
        document.documentElement.dataset.theme = 'day';
        await settle();
        delete document.documentElement.dataset.theme;
        await settle();
        // Each palette drawn once: back to one seen before is the kept tile.
        document.documentElement.style.setProperty('--chat-wallpaper-ink', '#ffffff');
        document.documentElement.style.setProperty('--chat-wallpaper-fill', '#242424');
        await settle();
        expect(paper().getAttribute('style')).toBe('background-image: url("blob:tile-ffffff-242424-1")');
        expect(drawn).toEqual(['#ffffff@1', '#2c6bed@1']);

        // Off the page it no longer listens.
        view.remove();
        document.documentElement.style.setProperty('--chat-wallpaper-ink', '#000000');
        await settle();
        expect(drawn).not.toContain('#000000@1');
    });

    it('stops listening once it leaves the page', async () => {
        const view = await mount(document.createElement('aim-chat-view') as AimChatView);
        view.remove();
        const before = view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!.getAttribute('data-kind');
        setWallpaperKind('plain');
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!.getAttribute('data-kind')).toBe(before);
    });
});

describe('red bubbles in the chat', () => {
    it('marks the rows in the clear of an encrypted chat as exposed, and none of its OMEMO rows', async () => {
        const { rowOf, done } = await page();
        await settle();
        const pond = HISTORY[PAVEL]!.find((m) => m.encryption === '')!;
        const sealed = HISTORY[PAVEL]!.find((m) => m.encryption === 'omemo')!;
        expect(rowOf(pond.timestamp).exposed).toBe(true);
        expect(rowOf(sealed.timestamp).exposed).toBe(false);
        await rowOf(pond.timestamp).updateComplete;
        expect(rowOf(pond.timestamp).shadowRoot!.querySelector('.bubble--danger .danger-line')?.textContent?.trim()).toBe('Not encrypted');
        await done();
    });
});

describe('the header\'s encryption button', () => {
    const lockOf = async (view: AimChatView) => {
        await settle();
        await view.updateComplete;
        // None until the chat's encryption state is read (#lockOn null).
        return vi.waitFor(() => {
            const l = view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock');
            if (!l) throw new Error('no padlock yet');
            return l;
        }, WAIT);
    };
    const tap = '; click for the OMEMO keys, right-click to choose the encryption';

    // A lock now, not a shield (the user, 2026-10-13: "It should be lock instead of shield"); the
    // weakest trust among the chat's active devices -- the mock's Pavel has a compromised one -- and
    // the version a send would use are still said in its title.
    it('draws a 1:1 chat\'s button as a lock, saying the weakest of its keys and the version it sends with', async () => {
        const { store, view, event, done } = await page();
        const emit = (state: Record<string, JsonValue>) => event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state });
        emit({ jid: PAVEL, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default', profiles: ['v2'], legacy_jids: [] });
        let lock = await lockOf(view);
        expect(lock.querySelector('svg.shield')).toBeNull();
        expect(lock.querySelector('svg[data-icon=lock]')).not.toBeNull();
        // Issue #69: his compromised device is a key that changed, not one the user refused.
        expect(lock.title).toBe(`OMEMO 2 · a key that changed${tap}`);
        emit({ jid: PAVEL, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default', profiles: ['v2', 'legacy'], legacy_jids: [PAVEL] });
        lock = await lockOf(view);
        expect(lock.title).toBe(`OMEMO 2 and 0.3 · a key that changed${tap}`);
        store.api.omemoSetEnabled(ACC, PAVEL, false);
        lock = await lockOf(view);
        expect(lock.classList.contains('lock--off')).toBe(true);
        expect(lock.querySelector('svg[data-icon=lockOpen]')).not.toBeNull();
        // Switched off by the user, it can be switched on again: the same gestures.
        expect(lock.title).toBe('Not end-to-end encrypted; click for the OMEMO keys, right-click to choose the encryption');
        await done();
    });

    // Issue #220: a mouse clicks and right-clicks; only a touch screen with no fine pointer taps and holds.
    it('says tap and hold on a touch screen, click and right-click with a mouse', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', media: q, addEventListener() {}, removeEventListener() {} }));
        try {
            const { view, event, done } = await page();
            event('omemo', 'ChatState', { acc: ACC, jid: PAVEL, state: { jid: PAVEL, enabled: false, explicit: true, peer_supports: 'yes', reason: 'user', profiles: ['v2'], legacy_jids: [] } });
            const lock = await lockOf(view);
            await vi.waitFor(() => expect(lock.title).toBe('Not end-to-end encrypted; tap for the OMEMO keys, hold to choose the encryption'), WAIT);
            await done();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('draws a room\'s as a lock too', async () => {
        const { view, done } = await page(ROOM);
        const lock = await lockOf(view);
        expect(lock.querySelector('svg[data-icon=lock]')).not.toBeNull();
        expect(lock.title.endsWith(tap)).toBe(true);
        await done();
    });

    it('judges the chat by the weakest active key: refused, else unchecked, else trusted, verified only when all are', () => {
        const d = (trust: string, verified = false, active = true): OmemoDevice => ({
            device: 1,
            trust,
            fingerprint: '05',
            active,
            label: '',
            profiles: [],
            lastActive: 0,
            verified,
            newFingerprint: '',
        });
        expect(chatTrust([d('trusted', true), d('compromised')])).toBe('refused');
        expect(chatTrust([d('trusted', true), d('untrusted', false, false)])).toBe('verified');
        expect(chatTrust([d('trusted', true), d('trusted')])).toBe('trusted');
        expect(chatTrust([d('trusted', true), d('undecided')])).toBe('unchecked');
        expect(chatTrust([])).toBe('unchecked');
        // Our own row: an undecided device beside a verified one gets nothing (libtacky's Usable), so it does not count.
        expect(outgoingTrust([d('trusted', true), d('undecided')], [], true).trust).toBe('verified');
        expect(outgoingTrust([d('trusted', true), d('undecided')], [], false).trust).toBe('verified');
        expect(outgoingTrust([d('undecided')], [], true)).toMatchObject({ trust: 'unchecked', weak: [{ trust: 'undecided' }] });
        expect(outgoingTrust([d('untrusted')], [], true).trust).toBe('unchecked');
    });

    it('marks our OMEMO 2 row by the devices it went to and says the version in its details', async () => {
        const { store, rowOf, done } = await page();
        const own = HISTORY[PAVEL]!.find((m) => m.is_outgoing && m.omemo_profiles?.includes('v2'))!;
        await settle();
        const row = rowOf(own.timestamp);
        await row.updateComplete;
        const mark = row.shadowRoot!.querySelector<HTMLElement>('.meta .omemo')!;
        expect(mark.querySelector('.omemo-v2, sup')).toBeNull();
        // Pavel's undecided device sits beside his verified one, so it got nothing; but blind trust is on and none
        // of ours is verified, so our own undecided Qt device got it, and it is the one the shield names.
        expect(mark.querySelector('svg.shield')!.getAttribute('data-trust')).toBe('unchecked');
        expect(mark.getAttribute('aria-label')).toBe('another.im (Qt) (you) · Undecided (OMEMO 2)');
        rightClick(row);
        store.ui.state.menu!.items.find((i) => i.label === 'View XML')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-xml', props: { version: 'OMEMO 2' } });
        await done();
    });

    // The user, 2026-10-25: "mine shield is with warning... all theirs device trusted. all my devices are trusted".
    // The owner, 2026-12-12: our own devices are trusted through the verify window alone, so the item is Verify.
    it('settles our own row\'s "!" from its menu by verifying the device it names, and draws a key trusted unchecked as the check', async () => {
        const { store, rowOf, frames, done } = await page();
        const own = HISTORY[PAVEL]!.find((m) => m.is_outgoing && m.omemo_profiles?.includes('v2'))!;
        await settle();
        const row = rowOf(own.timestamp);
        await row.updateComplete;
        const button = () => row.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!;
        const look = async () => {
            await settle();
            await row.updateComplete;
            return [button().querySelector('svg.shield')!.getAttribute('data-trust'), button().getAttribute('aria-label')];
        };
        button().click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('another.im (Qt) (you) · Undecided (OMEMO 2)');
        expect(menu.items.some((i) => i.label.startsWith('Trust'))).toBe(false);
        const verify = menu.items.find((i) => i.label === 'Verify another.im (Qt) (you)')!;
        expect(verify).toBeTruthy();
        expect(menu.items.at(-1)!.label).toBe('Encryption information');
        verify.run();
        expect(frames('verify', 'start').at(-1)).toMatchObject({ acc: ACC, device: 771001 });
        expect(frames('omemo', 'trust')).toEqual([]);
        // The window's emoji, They match, and the other device's match: the Qt one verified.
        const v = ownVerify(store);
        await vi.waitFor(() => expect(v.window?.sid && v.session(v.window.sid)?.state).toBe('ready'), WAIT);
        v.confirm();
        await vi.waitFor(() => expect(v.session(v.window!.sid!)?.state).toBe('done'), WAIT);
        // Our phone stays Accepted (trusted before, unchecked): the plain check, no warning.
        expect(await look()).toEqual(['trusted', 'Their devices · Trusted, not verified (OMEMO 2)']);
        button().click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Encryption information']);
        expect(frames('omemo', 'trust')).toEqual([]);
        await done();
    });

    // The user, 2026-10-27: a menu of 23 "Trust Device 4826" lines on our own row's "!".
    // The owner, 2026-12-12: ours are not trusted from here (the verify window alone): Review devices… is their way.
    it("counts our own row's undecided devices once there are more than three, theirs and ours apart, settles theirs at once and leaves ours to Review devices…", async () => {
        const { store, backend, rowOf, frames, done } = await page();
        const own = HISTORY[PAVEL]!.find((m) => m.is_outgoing && m.omemo_profiles?.includes('v2'))!;
        await settle();
        // Fourteen more of ours, and three more of Pavel's with his verified key now only trusted, so blind trust sends to his undecided ones too.
        backend.notify('mock', 'omemoDevices', { n: 14 });
        backend.notify('mock', 'omemoDevices', { jid: PAVEL, n: 3, blind: true });
        await settle();
        const row = rowOf(own.timestamp);
        await row.updateComplete;
        const button = row.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!;
        expect(button.getAttribute('aria-label')).toBe('19 devices · Undecided (OMEMO 2)');
        button.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('19 devices · Undecided (OMEMO 2)');
        expect(menu.subtitle).toBe('Sent to 4 devices of Pavel and 15 of yours that nobody has decided about');
        expect(menu.items.map((i) => i.label)).toEqual(['Review devices…', "Trust Pavel's new devices", 'Encryption information']);
        expect(menu.items.some((i) => i.label.startsWith('Trust Device'))).toBe(false);
        menu.items[1]!.run();
        const theirs = frames('omemo', 'trust');
        expect(theirs).toHaveLength(4);
        expect(theirs.every((f) => f.jid === PAVEL && f.state === 'trusted' && (f.blind === 1 || f.blind === true))).toBe(true);
        await settle();
        await row.updateComplete;
        button.click();
        // Pavel's settled: our fifteen are left, still counted, with Review devices… for them.
        expect(store.ui.state.menu!.subtitle).toBe('Sent to 15 of your devices that nobody has decided about');
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Review devices…', 'Encryption information']);
        store.ui.state.menu!.items[0]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { jid: ACC, review: true } });
        expect(frames('omemo', 'trust').filter((f) => f.jid === ACC)).toEqual([]);
        await done();
    });
});

// The user, 2026-10-31: "the status circle (colored -- online offline etc)
// should be moved upstairs, to the nick line (now its in presence line)".
describe('<aim-chat-view> presence dot on the name line', () => {
    it('draws the dot after the name and none in the presence line', async () => {
        const { store, view, event, done } = await page();
        event('presence', 'Changed', { acc: ACC, jid: PAVEL, show: 'available', status: 'On the bus' });
        await settle();
        await view.updateComplete;
        const header = view.shadowRoot!.querySelector('header')!;
        await vi.waitFor(() => expect(header.querySelector('.subject.presence')?.getAttribute('data-line')).toBe('status'));
        const title = header.querySelector('.who .title')!;
        const dot = title.querySelector(':scope > .dot');
        expect(dot).not.toBeNull();
        expect(dot!.previousElementSibling?.classList.contains('name')).toBe(true);
        const line = header.querySelector('.subject.presence')!;
        // The dot keeps the tone the line is coloured by, online one green (chat-actions.ts dotTone).
        const tone = [...line.classList].find((c) => c.startsWith('presence--'))!.slice('presence--'.length);
        expect(dot!.classList.contains(`dot--${tone === 'recent' ? 'good' : tone}`)).toBe(true);
        expect(line.querySelector('.dot')).toBeNull();
        expect(line.textContent!.trim()).toBe('On the bus');
        expect(store.state.openChat).toBe(PAVEL);
        await done();
    });

    it('draws no dot in a room', async () => {
        const { view, done } = await page(ROOM);
        await settle();
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('header .dot')).toBeNull();
        await done();
    });
});

// The user, 2026-10-31: "the call button is missing literally only when we're
// offline and reconnecting... so if we're offline and reconnecting we may show
// call button but inactive". While our account is not connected the presence
// table is empty and every contact reads as not callable, so the header shows
// the button greyed for a roster contact; connected, the old rule: shown only
// where the list says the contact can take a call.
describe('<aim-chat-view> call button while our account is offline', () => {
    const NADIA = 'nadia@example.org';
    const callButton = (view: AimChatView) => view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools button.call');
    /** Drawn inactive yet focusable, its reason its description (RV18 M4). */
    const inactive = (b: HTMLButtonElement | null | undefined) => {
        if (!b) return undefined;
        const why = b.getAttribute('aria-describedby');
        return !b.disabled && b.getAttribute('aria-disabled') === 'true' && !!why && b.getRootNode() instanceof ShadowRoot && (b.getRootNode() as ShadowRoot).getElementById(why)?.textContent === b.title;
    };
    const up = async (store: Store) => vi.waitFor(() => expect(store.state.connState[ACC]).toBe('connected'), WAIT);
    const conn = async (view: AimChatView, event: (m: string, n: string, a: Record<string, JsonValue>) => void, state: string) => {
        event('conn', 'State', { acc: ACC, state });
        await settle();
        await view.updateComplete;
    };

    it('connected: enabled for a contact who can take a call', async () => {
        const { store, view, done } = await page();
        await up(store);
        await view.updateComplete;
        const button = callButton(view);
        expect(button).not.toBeNull();
        expect(button!.disabled).toBe(false);
        expect(button!.title).toBe('Call');
        await done();
    });

    it('connected: greyed and dead for a contact online whose devices take no call', async () => {
        const { store, view, done } = await page(NADIA);
        await up(store);
        await view.updateComplete;
        expect(store.state.chats.find((c) => c.jid === NADIA)?.callable).toBe(false);
        const button = callButton(view);
        expect(button).not.toBeNull();
        expect(inactive(button)).toBe(true);
        expect(button!.classList.contains('call--away')).toBe(false);
        expect(button!.title).toBe('This contact cannot take a call right now.');
        await done();
    });

    // The user, 2026-11-20: "the call button should present, but be inactive
    // (as in contact info) but be pressable with a warning (videocall too)".
    it('connected: a contact who appears offline gets the button drawn inactive yet pressable; voice and video both ask first, then ring', async () => {
        const { store, view, event, done } = await page(NADIA);
        await up(store);
        // Nadia gone offline; said until it sticks, past the connect's own re-read of the list.
        await vi.waitFor(async () => {
            event('chatlist', 'Item', { acc: ACC, item: { jid: NADIA, name: 'Nadia', source: 'roster', subscription: 'both', last_activity: 1, callable: false, presence: '' } });
            await settle();
            await view.updateComplete;
            expect(callButton(view)?.title).toBe('Nadia appears to be offline');
        }, WAIT);
        // As the shell does (app-shell.ts): the header's start-call goes to the store.
        view.addEventListener('start-call', (e) => {
            const { jid, video } = (e as CustomEvent<{ jid: string; video: boolean }>).detail;
            store.startCall(jid, video);
        });
        const button = callButton(view)!;
        expect(button.disabled).toBe(false);
        expect(button.getAttribute('aria-disabled')).toBeNull();
        expect(button.classList.contains('call--away')).toBe(true);
        expect(button.title).toBe('Nadia appears to be offline');
        // The reason is read as its description, not only a title (RV18 M4).
        expect(view.shadowRoot!.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('Nadia appears to be offline');
        const starts = () => (store.backend.request as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => c[0] === 'calls' && c[1] === 'start');
        for (const [label, video] of [['Audio call', false], ['Video call', true]] as const) {
            button.click();
            const menu = store.ui.state.menu!;
            expect(menu.items.map((i) => i.label)).toEqual(['Audio call', 'Video call']);
            const item = menu.items.find((i) => i.label === label)!;
            // This page's engine has no video: greyed, as for anyone (the store's test rings video, calls.test.ts).
            if (item.disabled) continue;
            const before = starts().length;
            item.run();
            await settle();
            // Asked first: nothing rings yet.
            const dialog = store.ui.state.dialog as { type: string; title: string; confirm: string; resolve: (ok: boolean) => void } | null;
            expect(dialog?.type).toBe('confirm');
            expect(dialog!.title).toBe('Nadia appears to be offline. Call anyway?');
            expect(dialog!.confirm).toBe('Call');
            expect(starts()).toHaveLength(before);
            // Cancel: nothing.
            dialog!.resolve(false);
            await settle();
            expect(starts()).toHaveLength(before);
            // Again, and Call: the call is placed as any other.
            item.run();
            await settle();
            (store.ui.state.dialog as unknown as { resolve: (ok: boolean) => void }).resolve(true);
            await settle();
            expect(starts()).toHaveLength(before + 1);
            expect((starts().at(-1)![2] as { to?: string }).to).toBe(NADIA);
            expect(!!(starts().at(-1)![2] as { video?: unknown }).video).toBe(video);
            for (const c of Object.values(store.state.calls)) store.callAction(c.key, 'hangup');
            await settle();
        }
        await done();
    });

    it('disconnected: shown and disabled for a roster contact, callable or not, titled Offline', async () => {
        for (const jid of [PAVEL, NADIA]) {
            const { store, view, event, done } = await page(jid);
            await up(store);
            await conn(view, event, 'disconnected');
            const button = callButton(view);
            expect(button).not.toBeNull();
            expect(inactive(button)).toBe(true);
            expect(button!.title).toBe('Offline');
            button!.click();
            expect(store.ui.state.menu).toBeNull();
            // Pressed, it says why.
            expect(store.ui.state.toast).toBe('Offline');
            await done();
        }
    });

    it('reconnecting and connecting: disabled, the title says which', async () => {
        const { store, view, event, done } = await page(NADIA);
        await up(store);
        await conn(view, event, 'waiting');
        expect(inactive(callButton(view))).toBe(true);
        expect(callButton(view)?.title).toBe('Reconnecting…');
        for (const state of ['connecting', 'authenticating', 'binding']) {
            await conn(view, event, state);
            expect(inactive(callButton(view))).toBe(true);
            expect(callButton(view)?.title).toBe('Connecting…');
        }
        await done();
    });

    it('follows the account back up: the old rule again', async () => {
        const nadia = await page(NADIA);
        await up(nadia.store);
        await conn(nadia.view, nadia.event, 'disconnected');
        expect(inactive(callButton(nadia.view))).toBe(true);
        await conn(nadia.view, nadia.event, 'connected');
        expect(inactive(callButton(nadia.view))).toBe(true);
        expect(callButton(nadia.view)?.title).toBe('This contact cannot take a call right now.');
        await nadia.done();

        const pavel = await page();
        await up(pavel.store);
        await conn(pavel.view, pavel.event, 'disconnected');
        expect(inactive(callButton(pavel.view))).toBe(true);
        await conn(pavel.view, pavel.event, 'connected');
        expect(callButton(pavel.view)?.disabled).toBe(false);
        expect(callButton(pavel.view)?.title).toBe('Call');
        await pavel.done();
    });

    it('offline too: none in a room, a private message or a stranger\'s chat', async () => {
        for (const jid of [ROOM, 'tacky@conference.another.im/Kalev']) {
            const { store, view, event, done } = await page(jid);
            await up(store);
            await conn(view, event, 'disconnected');
            expect(callButton(view)).toBeNull();
            await done();
        }
    });
});

// The user, 2026-11-22: "by default, when we are connecting, we can't send a
// message, buttons are inactive, and when we press it, it asks a
// confirmation with an option to remember the decision"; and an account
// switched off sends nothing, no question asked (state/offline-send.ts).
describe('<aim-chat-view> composer while our account is not connected', () => {
    const up = async (store: Store) => vi.waitFor(() => expect(store.state.connState[ACC]).toBe('connected'), WAIT);
    const conn = async (view: AimChatView, event: (m: string, n: string, a: Record<string, JsonValue>) => void, state: string) => {
        event('conn', 'State', { acc: ACC, state });
        await settle();
        await view.updateComplete;
    };
    const composer = async (view: AimChatView) => {
        const c = view.shadowRoot!.querySelector('aim-composer')!;
        await c.updateComplete;
        return c;
    };
    const send = async (view: AimChatView, words: string) => {
        const c = await composer(view);
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.value = words;
        area.dispatchEvent(new Event('input'));
        await c.updateComplete;
        c.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle();
    };

    it('connected: Send as ever, nothing held', async () => {
        const { store, view, frames, done } = await page();
        await up(store);
        await view.updateComplete;
        expect((await composer(view)).hold).toBeNull();
        await send(view, 'hi');
        expect(store.ui.state.dialog).toBeNull();
        expect(frames('message', 'send')).toHaveLength(1);
        await done();
    });

    it("reconnecting: Send greyed, a press asks, Send with Don't ask again sends and turns the setting on", async () => {
        const { store, view, event, frames, done } = await page();
        await up(store);
        await conn(view, event, 'waiting');
        const c = await composer(view);
        expect(c.hold).toEqual({ why: 'Reconnecting…', hard: false });
        await send(view, 'later');
        expect(frames('message', 'send')).toHaveLength(0);
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        expect(d.text).toBe('Send when back online?');
        // The words wait in the field for the answer.
        expect(c.shadowRoot!.querySelector('textarea')!.value).toBe('later');
        d.option!.on = true;
        d.resolve(true);
        await settle();
        expect(frames('message', 'send')).toEqual([expect.objectContaining({ acc: ACC, chat: PAVEL, body: 'later' })]);
        expect(store.settings.get('send_offline')).toBe('1');
        await view.updateComplete;
        expect((await composer(view)).hold).toBeNull();
        await done();
    });

    it('connecting: Cancel keeps the words and sends nothing', async () => {
        const { store, view, event, frames, done } = await page();
        await up(store);
        await conn(view, event, 'connecting');
        expect((await composer(view)).hold?.why).toBe('Connecting…');
        await send(view, 'kept');
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.resolve(false);
        await settle();
        expect(frames('message', 'send')).toHaveLength(0);
        expect((await composer(view)).shadowRoot!.querySelector('textarea')!.value).toBe('kept');
        await done();
    });

    it('account switched off: held hard, a press says why and asks nothing', async () => {
        const { store, view, event, frames, done } = await page();
        await up(store);
        // The rail's state, as boot makes it (for Delivery).
        const accounts = accountsState(store);
        await vi.waitFor(() => expect(accounts.known(ACC)).toBe(true), WAIT);
        store.settings.set('send_offline', '1');
        event('account', 'Disabled', { acc: ACC });
        await conn(view, event, 'disconnected');
        expect((await composer(view)).hold).toEqual({ why: 'Account is off', hard: true });
        await send(view, 'nope');
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.toast).toBe('Account is off');
        expect(frames('message', 'send')).toHaveLength(0);
        await done();
    });
});

describe('<aim-chat-view> on an OTR secret chat', () => {
    const SECRET = 'mira@example.org/desk';

    it("heads it as the contact's, OTR's green lock before the name, its state and device under it; no search, calls or OMEMO lock", async () => {
        const { view, event, done } = await page(SECRET);
        await settle();
        await view.updateComplete;
        const root = view.shadowRoot!;
        const title = root.querySelector('.who-button.secret .title')!;
        expect(title.querySelector('.name')!.textContent).toBe('Mira');
        const lock = title.querySelector('.kind-lock')!;
        expect(lock.nextElementSibling!.classList.contains('name')).toBe(true);
        expect(lock.classList.contains('kind-lock--otr')).toBe(true);
        expect(lock.getAttribute('title')).toBe('Secret chat, not verified');
        expect(root.querySelector('.secret-line')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Encrypted, not verified · desk');
        expect((root.querySelector('.who-button.secret aim-avatar') as HTMLElement & { jid: string }).jid).toBe('mira@example.org');
        expect(root.querySelector('.tools [title="Search this chat"]')).toBeNull();
        expect(root.querySelector('.tool.call')).toBeNull();
        expect(root.querySelector('.tool.secret-verify')).not.toBeNull();
        expect(root.querySelector('aim-secret-bar')).not.toBeNull();
        expect(root.querySelector('aim-request-bar')).toBeNull();
        expect(root.querySelector('aim-key-review-bar')).toBeNull();
        // Text only: no paperclip, no stickers, no voice note.
        const composer = root.querySelector('aim-composer')!;
        await composer.updateComplete;
        expect(composer.shadowRoot!.querySelector('.attach')).toBeNull();
        expect(composer.shadowRoot!.querySelector('.media')).toBeNull();
        // SMP verified: the lock stays green, its words and the line under the name say so.
        event('otr', 'State', { acc: ACC, jid: SECRET, state: 'encrypted', trust: 'smp', fingerprint: 'AAAAAAAA BBBBBBBB CCCCCCCC DDDDDDDD EEEEEEEE', emoji: '', ssid: '', ssid_bold: '', by: '', fingerprint_changed: false });
        await view.updateComplete;
        expect(root.querySelector('.who-button.secret .kind-lock')!.getAttribute('title')).toBe('Secret chat, verified by question (SMP)');
        expect(root.querySelector('.secret-line')!.textContent).toContain('Encrypted, verified with a secret');
        await done();
    });

    it('gives the composer way to the gate once the peer ends it', async () => {
        const { view, event, done } = await page(SECRET);
        await settle();
        event('otr', 'State', { acc: ACC, jid: SECRET, state: 'finished', trust: 'untrusted', fingerprint: '', emoji: '', ssid: '', ssid_bold: '', by: 'peer', fingerprint_changed: false });
        await view.updateComplete;
        const root = view.shadowRoot!;
        expect(root.querySelector('aim-composer')).toBeNull();
        const gate = root.querySelector('aim-secret-gate')!;
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.restart')).not.toBeNull();
        await done();
    });
});

// The user, 2026-11-04: Signal as the reference for disappearing messages,
// whose header writes the timer under the name ("⏱ 1d").
describe('<aim-chat-view> the disappearing-messages timer under the name', () => {
    it('writes it under the name, a dot after it only when status words follow', async () => {
        const { view, event, done } = await page();
        await settle();
        event('ephemeral', 'TimerChanged', { acc: ACC, jid: PAVEL, seconds: 86_400, by: PAVEL });
        await settle();
        await view.updateComplete;
        const header = view.shadowRoot!.querySelector('header')!;
        await vi.waitFor(() => expect(header.querySelector('.under .ephemeral-mark')?.textContent!.trim()).toBe('1d'));
        expect(header.querySelector('.title .ephemeral-mark')).toBeNull();
        const mark = header.querySelector('.under .ephemeral-mark')!;
        expect(mark.getAttribute('title')).toBe('Disappearing messages: 1 day');
        expect(mark.querySelector('svg')).not.toBeNull();
        // A dot between the timer and the status words, none when the line has no words.
        const words = header.querySelector('.subject.presence')!.textContent!.trim();
        expect(!!header.querySelector('.under .timer-sep')).toBe(words !== '');
        event('presence', 'Changed', { acc: ACC, jid: PAVEL, show: 'available', status: 'On the bus' });
        await settle();
        await view.updateComplete;
        await vi.waitFor(() => expect(header.querySelector('.subject.presence')?.textContent!.trim()).toBe('On the bus'));
        const sep = header.querySelector('.under .timer-sep')!;
        expect(sep.textContent).toBe('·');
        expect(sep.previousElementSibling).toBe(header.querySelector('.under .ephemeral-mark'));
        expect(header.querySelector('.under')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('1d·On the bus');
        await done();
    });
});

describe('a members-only room\'s membership notices', () => {
    it('draws them as centred lines, the same change of several people close together on one', async () => {
        const { view, backend, done } = await page(ROOM);
        backend.notify('mock', 'roomMembership', { jid: ROOM });
        const lines = () =>
            [...view.shadowRoot!.querySelectorAll('aim-service-row')]
                .filter((r) => r.message?.content?.type === 'muc_membership')
                .map((r) => r.shadowRoot!.querySelector('.what')?.textContent ?? '');
        await vi.waitFor(() => expect(lines()).toHaveLength(3), WAIT);
        expect(lines()).toEqual(['lena, omar, and 2 others joined', 'mira is now Mirabel', 'troll was banned']);
        await done();
    });

    it('draws a MUX room\'s events the same way: joins together, a leave, a nick change by its nicks', async () => {
        const { view, backend, done } = await page(ROOM);
        backend.notify('mock', 'roomMembership', { jid: ROOM, mux: true });
        const lines = () =>
            [...view.shadowRoot!.querySelectorAll('aim-service-row')]
                .filter((r) => r.message?.content?.type === 'muc_membership')
                .map((r) => r.shadowRoot!.querySelector('.what')?.textContent ?? '');
        await vi.waitFor(() => expect(lines()).toEqual(['vera, walt, and xena joined', 'yuri left', 'zoe is now Zoya']), WAIT);
        await done();
    });

    it('names the person as the members\' list does: the roster\'s name before the room nick, libtacky\'s name before the address', async () => {
        const { view, event, done } = await page(ROOM);
        // Mira is in the mock's roster as "Mira".
        const row = (id: string, ts: number, content: Record<string, JsonValue>): Record<string, JsonValue> => ({
            id, timestamp: ts, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: '', content,
        });
        const ts = Date.now() * 1000;
        event('message', 'New', { acc: ACC, jid: ROOM, message: row('mm-1', ts, { type: 'muc_membership', kind: 'removed', nick: 'mirr', jid: 'mira@example.org', body: 'mirr was removed' }) });
        event('message', 'New', { acc: ACC, jid: ROOM, message: row('mm-2', ts + 3_600_000_000, { type: 'muc_membership', kind: 'joined', nick: '', jid: 'eve@example.org', name: 'Eve', body: 'Eve joined' }) });
        const lines = () =>
            [...view.shadowRoot!.querySelectorAll('aim-service-row')]
                .filter((r) => r.message?.content?.type === 'muc_membership')
                .map((r) => r.shadowRoot!.querySelector('.what')?.textContent ?? '');
        await vi.waitFor(() => expect(lines()).toEqual(['Mira was removed', 'Eve joined']), WAIT);
        await done();
    });

    it('draws a notice of a kind it does not know as a centred line with its English body, not a bubble', async () => {
        const { view, event, done } = await page(ROOM);
        const ts = Date.now() * 1000;
        const base = { is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: '' };
        event('message', 'New', { acc: ACC, jid: ROOM, message: { ...base, id: 'nk-1', timestamp: ts, content: { type: 'room_moved', kind: 'joined', body: 'The room moved' } } });
        await vi.waitFor(() => expect([...view.shadowRoot!.querySelectorAll('aim-service-row')].some((r) => r.shadowRoot!.querySelector('.what')?.textContent === 'The room moved')).toBe(true), WAIT);
        expect([...view.shadowRoot!.querySelectorAll('aim-message-row')].some((r) => (r as unknown as { message?: { id?: string } }).message?.id === 'nk-1')).toBe(false);
        await done();
    });
});
