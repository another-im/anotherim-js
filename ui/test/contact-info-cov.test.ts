// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { botCommands } from '../src/state/bot-commands.js';
import { gatewayChats } from '../src/state/gateway-chat.js';
import { Store } from '../src/state/store.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/contact-info.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * Contact info's corners the page's own tests leave: devices that are away
 * for long or show something unknown, a server that answers none of the
 * page's reads, our own picture (removed, chosen, unreadable), our name's
 * editor left with Esc or unchanged, a phone number to copy, a request we
 * sent to a stranger, a gateway bot's commands on More, and the tiles'
 * words made to fit.
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';

function entry(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: REED,
        name: 'Reed',
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

/** A store over the fake transport holding `row`; `before` runs on it before the page mounts on `jid`. */
async function mounted(row: ChatEntry | null, jid = REED, before?: (t: FakeTransport) => void | Promise<void>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', (row ? [row] : []) as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    await before?.(transport);
    await flush();
    transport.sent = [];
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, q, redraw };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('their devices', () => {
    it('lists extended away below do not disturb’s betters, and a show it does not know last', async () => {
        const { transport, el, redraw } = await mounted(entry({ subscription: 'both' }));
        transport.answer('presence', 'resources', {
            odd: { show: 'busy-ish', status: '', priority: 0, idle_since: 0, client_form: '', client: {} },
            dnd: { show: 'dnd', status: '', priority: 0, idle_since: 0, client_form: '', client: {} },
            xa: { show: 'xa', status: '', priority: 0, idle_since: 0, client_form: '', client: {} },
            away: { show: 'away', status: '', priority: 0, idle_since: 0, client_form: '', client: {} },
        });
        await redraw();
        const names = [...el.shadowRoot!.querySelectorAll('ul.devices > li.res .res-name')].map((n) => n.textContent!.trim());
        expect(names).toEqual(['away', 'xa', 'dnd', 'odd']);
    });
});

describe('a server that answers none of the reads', () => {
    it('still draws the page from the roster: no devices, no published names', async () => {
        const { transport, q, redraw } = await mounted(entry({ subscription: 'both' }));
        transport.fail('vcard', 'get', 'service-unavailable');
        transport.fail('presence', 'resources', 'not connected');
        transport.fail('nick', 'get', 'not connected');
        await redraw();
        expect(q('.head .name .name-text')!.textContent).toBe('Reed');
        expect(q('.fact.address .jid')!.textContent!.trim()).toBe(REED);
        expect(q('ul.devices')).toBeNull();
        expect(q('.vcard')).toBeNull();
        // The nick read failed: nothing fetched from their server after it.
        expect(transport.calls('nick', 'fetch')).toEqual([]);
    });
});

describe('their published card', () => {
    it('lists their phone numbers, each a tel: link and copied by the tool beside it', async () => {
        const { transport, store, el, redraw } = await mounted(entry({}));
        transport.answer('vcard', 'get', { fn: '', given: '', family: '', nickname: '', email: [], tel: ['+372 5555 0101', '+372 5555 0102'] });
        await redraw();
        const tels = [...el.shadowRoot!.querySelectorAll<HTMLAnchorElement>('.vcard-tel a.tel')];
        expect(tels.map((b) => b.textContent)).toEqual(['+372 5555 0101', '+372 5555 0102']);
        expect(tels.map((b) => b.getAttribute('href'))).toEqual(['tel:+37255550101', 'tel:+37255550102']);
        expect(el.shadowRoot!.querySelector('.vcard-tel .caption')!.textContent).toBe('Phone');
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined as never);
        el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.vcard-tel .copy-tel')[1]!.click();
        expect(copy).toHaveBeenCalledWith('+372 5555 0102');
    });

    it('a number with no digits is copied on a tap, not dialled', async () => {
        const { transport, store, el, redraw } = await mounted(entry({}));
        transport.answer('vcard', 'get', { tel: ['ask me'] });
        await redraw();
        expect(el.shadowRoot!.querySelector('.vcard-tel a')).toBeNull();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined as never);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.vcard-tel button.tel')!.click();
        expect(copy).toHaveBeenCalledWith('ask me');
    });
});

describe('a stranger we asked', () => {
    it('says the request is sent in place of offering it again', async () => {
        const { q } = await mounted(entry({ source: 'free', name: '', subscription: 'none', ask: 'subscribe' } as Partial<ChatEntry>));
        expect(q('.card.sharing h3')!.textContent).toBe('Not in your contacts');
        expect(q('.card.sharing .sent')!.textContent).toContain('Request sent');
        expect(q('.ask')).toBeNull();
    });
});

describe('My profile: our picture and our name', () => {
    it('removes our picture, the buttons gone while it is removed and the words cleared after', async () => {
        const { transport, q, redraw } = await mounted(null, ACC, (t) => t.event('avatar', 'Update', { acc: ACC, jid: ACC, hash: 'abc123' }));
        const remove = q('.chip-bar .remove-avatar')!;
        expect(remove.title).toBe('Remove the picture');
        remove.click();
        await redraw();
        expect(transport.calls('avatar', 'disable').map(([a]) => a)).toEqual([{ acc: ACC }]);
        expect(q('.chip-bar')).toBeNull();
        expect(q('.picture .tap')!.hasAttribute('disabled')).toBe(true);
        expect(q('.avatar-status')!.textContent).toBe('Removing');
        transport.answer('avatar', 'disable', null);
        await redraw();
        expect(q('.avatar-status')).toBeNull();
        expect(q('.chip-bar .set-avatar')).not.toBeNull();
        // The picture gone (its <Update> with no hash): no × left to remove it (issue #253 K90).
        transport.event('avatar', 'Update', { acc: ACC, jid: ACC, hash: '' });
        await redraw();
        expect(q('.chip-bar .remove-avatar')).toBeNull();
        expect(q('.chip-bar .set-avatar')).not.toBeNull();
    });

    it('opens the file picker from either button, and says so in red when the picked file is no picture', async () => {
        const { transport, q, redraw } = await mounted(null, ACC);
        const input = q('.picture input[type=file]') as HTMLInputElement;
        const click = vi.spyOn(input, 'click').mockImplementation(() => {});
        q('.chip-bar .set-avatar')!.click();
        q('.picture .tap')!.click();
        expect(click).toHaveBeenCalledTimes(2);

        // A change with nothing picked does nothing.
        input.dispatchEvent(new Event('change'));
        await redraw();
        expect(q('.avatar-status')).toBeNull();

        const file = new File(['not a picture'], 'notes.png', { type: 'image/png' });
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new Event('change'));
        await vi.waitFor(async () => {
            await redraw();
            expect(q('.avatar-status.error')).not.toBeNull();
        }, WAIT);
        expect(q('.avatar-status')!.textContent!.length).toBeGreaterThan(0);
        expect(transport.calls('avatar', 'publish')).toEqual([]);
    });

    it('puts our name back on Esc, and closes the editor on Enter without saving an unchanged name', async () => {
        const { transport, q, el, redraw } = await mounted(null, ACC);
        for (const [, token] of transport.calls('nick', 'get')) transport.deliver(['result', token!, 'Ann']);
        await redraw();
        expect(q('.fact.own-name .nick-text')!.textContent).toBe('Ann');

        q('.fact.own-name .pencil')!.click();
        await el.updateComplete;
        // The check sits in the field's own row, level with it (#165).
        expect(q('.fact.own-name .edit-row #nick')).not.toBeNull();
        expect(q('.fact.own-name .edit-row .pencil')).not.toBeNull();
        let input = q('#nick') as HTMLInputElement;
        input.value = 'Annie';
        input.dispatchEvent(new Event('input'));
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true });
        const outside = vi.fn();
        el.addEventListener('keydown', outside);
        input.dispatchEvent(esc);
        await el.updateComplete;
        // Esc is the editor's: the sheet is not told.
        expect(outside).not.toHaveBeenCalled();
        expect(q('#nick')).toBeNull();
        expect(q('.fact.own-name .nick-text')!.textContent).toBe('Ann');

        q('.fact.own-name .pencil')!.click();
        await el.updateComplete;
        input = q('#nick') as HTMLInputElement;
        input.value = ' Ann ';
        input.dispatchEvent(new Event('input'));
        transport.sent = [];
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await el.updateComplete;
        expect(q('#nick')).toBeNull();
        expect(transport.calls('nick', 'set')).toEqual([]);
        expect(transport.calls('account', 'set')).toEqual([]);
    });
});

describe('the tiles’ words', () => {
    it('shrink half a pixel at a time until each fits, and the one that never does goes on two lines', async () => {
        // A tile's width: a word's length in characters times 0.6 of its size, against 60px.
        const fontPx = (el: HTMLElement) => parseFloat(el.style.fontSize) || 12;
        vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return (this.textContent ?? '').trim().length * fontPx(this) * 0.6;
        });
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(60);
        let seen: ResizeObserverCallback | null = null;
        vi.stubGlobal(
            'ResizeObserver',
            class {
                constructor(private cb: ResizeObserverCallback) {}
                observe(el: Element) {
                    if (el.classList.contains('tiles')) seen = this.cb;
                }
                disconnect() {}
            },
        );
        const { el } = await mounted(entry({ subscription: 'both' }));
        const words = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.tiles .tile .word:not(.long)')];
        expect(words.map((w) => w.textContent!.trim())).toEqual(['Open chat', 'Call', 'Encryption', 'More']);
        // "Encryption" in German is too long at any size.
        words[2]!.textContent = 'Verschlüsselung';
        const fire = (width: number) => seen!([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
        fire(320);
        expect(words.map((w) => w.style.fontSize)).toEqual(['8px', '8px', '8px', '8px']);
        expect(words.map((w) => w.classList.contains('wrap'))).toEqual([false, false, true, false]);

        // The same width again (a word on two lines changed only the height): nothing is measured.
        words[2]!.textContent = 'Encryption';
        fire(320);
        expect(words[2]!.classList.contains('wrap')).toBe(true);
        // A new width: measured afresh, the words fit at 10px.
        fire(300);
        expect(words.map((w) => w.style.fontSize)).toEqual(['10px', '10px', '10px', '10px']);
        expect(words.some((w) => w.classList.contains('wrap'))).toBe(false);
    });
});

describe('a gateway bot’s page', () => {
    it('lists its other commands on More, each opening the command sheet', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const acc = store.state.activeAccount;
        await backend.request('mock', 'bot', {});
        await gatewayChats(store).gatewayOf(acc, TELEGRAM_PEER);
        const b = botCommands(store);
        b.isBot(acc, TELEGRAM_PEER);
        await vi.waitFor(() => expect(b.isBot(acc, TELEGRAM_PEER)).toBe(true), WAIT);

        const el = document.createElement('aim-contact-info') as AimContactInfo;
        el.store = store;
        el.acc = acc;
        el.jid = TELEGRAM_PEER;
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLElement>('.tile.more')!.click();
        const items = store.ui.state.menu!.items;
        const labels = items.map((i) => i.label);
        expect(labels).toEqual(expect.arrayContaining(['Block', 'Refresh profile', 'Restart']));
        const restart = items.find((i) => i.label === 'Restart')!;
        restart.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc, jid: TELEGRAM_PEER, commandName: 'Restart' } });
        await backend.stop();
    });
});
