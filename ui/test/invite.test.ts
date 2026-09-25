// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Ecc, QrCode } from '../src/vendor/qrcodegen.js';
import { qrPath } from '../src/views/qr-code.js';
import { InviteCode } from '../src/state/invite.js';
import { Store } from '../src/state/store.js';
import { bareJid, plausibleJid } from '../src/views/jid.js';
import '../src/views/invite-sheet.js';
import '../src/views/chat-picker.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

/** The module grid as rows of '#' and '.'. */
function grid(qr: QrCode): string[] {
    const rows: string[] = [];
    for (let y = 0; y < qr.size; y++) {
        let row = '';
        for (let x = 0; x < qr.size; x++) row += qr.getModule(x, y) ? '#' : '.';
        rows.push(row);
    }
    return rows;
}

const FINDER = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];

function finderAt(rows: string[], x: number, y: number): string[] {
    return rows.slice(y, y + 7).map((r) => r.slice(x, x + 7));
}

describe('qrcodegen', () => {
    it('encodes HELLO WORLD at version 1, exactly as the C++ library does', () => {
        // The reference is third_party/qrcodegen (C++) in the Qt tree, run
        // on the same string at the same ECC level: mask 0, 21 modules.
        const qr = QrCode.encodeText('HELLO WORLD', Ecc.MEDIUM);
        expect(qr.size).toBe(21);
        expect(qr.version).toBe(1);
        expect(qr.mask).toBe(0);
        const rows = grid(qr);
        expect(finderAt(rows, 0, 0)).toEqual(FINDER);
        expect(finderAt(rows, 14, 0)).toEqual(FINDER);
        expect(finderAt(rows, 0, 14)).toEqual(FINDER);
        // Timing pattern between the finders, on row and column 6.
        expect(rows[6]!.slice(8, 13)).toBe('#.#.#');
        expect(rows.slice(8, 13).map((r) => r[6]).join('')).toBe('#.#.#');
        // The dark module that is always there, beside the lower finder.
        expect(rows[21 - 8]![8]).toBe('#');
    });

    it('sizes an invitation link the way the Qt sheet does: version 4 in byte mode', () => {
        const qr = QrCode.encodeText('xmpp:ann@another.im?roster;preauth=AbCdEfGhIjKlMnOpQrStUvWxYz0', Ecc.MEDIUM);
        expect(qr.size).toBe(33);
        expect(qr.mask).toBe(4);
        const rows = grid(qr);
        expect(finderAt(rows, 0, 0)).toEqual(FINDER);
        expect(finderAt(rows, 26, 0)).toEqual(FINDER);
        expect(finderAt(rows, 0, 26)).toEqual(FINDER);
        // Version 4's one alignment pattern, centred at (26, 26).
        expect(rows.slice(24, 29).map((r) => r.slice(24, 29))).toEqual(['#####', '#...#', '#.#.#', '#...#', '#####']);
    });

    it('draws version information once the code is version 7 or more', () => {
        const qr = QrCode.encodeText('x'.repeat(300), Ecc.MEDIUM);
        expect(qr.size).toBe(69);
        expect(qr.version).toBe(13);
    });

    it('turns the grid into one path of unit squares inside the quiet zone', () => {
        const { size, path } = qrPath('HELLO WORLD');
        expect(size).toBe(21);
        const squares = path.trim().split(' ');
        const dark = grid(QrCode.encodeText('HELLO WORLD', Ecc.MEDIUM)).join('').split('#').length - 1;
        expect(squares).toHaveLength(dark);
        expect(squares[0]).toBe('M4,4h1v1h-1z');
    });
});

describe('InviteCode', () => {
    it('makes a code with roster invite and accepts one with roster acceptInvite', async () => {
        const { transport, backend } = await fakeBackend();
        const code = new InviteCode(backend, ACC);
        code.create();
        expect(transport.sent).toEqual([['roster', 'invite', { acc: ACC }, expect.any(Number)]]);
        expect(code.state.busy).toBe(true);
        // One at a time.
        code.create();
        expect(transport.sent).toHaveLength(1);
        transport.answer('roster', 'invite', 'xmpp:ann@another.im?roster;preauth=T');
        await flush();
        expect(code.state).toMatchObject({ uri: 'xmpp:ann@another.im?roster;preauth=T', busy: false });

        code.accept('  xmpp:bob@x?roster;preauth=Q  ');
        expect(transport.calls('roster', 'acceptInvite')[0]![0]).toEqual({ acc: ACC, uri: 'xmpp:bob@x?roster;preauth=Q' });
        transport.answer('roster', 'acceptInvite', 'bob@x');
        await flush();
        expect(code.state.accepted).toBe('bob@x');
    });

    it('shows a refusal as the error, and drops an answer that came after a reset', async () => {
        const { transport, backend } = await fakeBackend();
        const code = new InviteCode(backend, ACC);
        code.accept('nonsense');
        transport.fail('roster', 'acceptInvite', 'not an xmpp: URI');
        await flush();
        expect(code.state).toMatchObject({ error: 'not an xmpp: URI', busy: false });
        code.create();
        code.reset();
        transport.answer('roster', 'invite', 'xmpp:late');
        await flush();
        expect(code.state.uri).toBe('');
    });
});

describe('<aim-invite-sheet>', () => {
    async function mounted(uri = '') {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-invite-sheet');
        el.store = store;
        el.acc = ACC;
        el.uri = uri;
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('mints a code on open and draws it as a QR code with its link', async () => {
        const { transport, store, el } = await mounted();
        expect(transport.calls('roster', 'invite')).toHaveLength(1);
        transport.answer('roster', 'invite', 'xmpp:ann@another.im?roster;preauth=T');
        await flush();
        await el.updateComplete;
        const qr = el.shadowRoot!.querySelector('aim-qr-code')!;
        expect(qr.value).toBe('xmpp:ann@another.im?roster;preauth=T');
        await qr.updateComplete;
        expect(qr.shadowRoot!.querySelector('path')!.getAttribute('d')).toMatch(/^M\d+,\d+h1v1h-1z/);
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#invite-link')!.value).toContain('preauth=T');
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.copy')!.click();
        expect(copy).toHaveBeenCalledWith('xmpp:ann@another.im?roster;preauth=T', 'Link copied');
        el.remove();
    });

    it('opens on the accept half for an invitation handed in, and reports where it went', async () => {
        const { transport, el } = await mounted('xmpp:bob@x?roster;preauth=Q');
        expect(transport.calls('roster', 'invite')).toHaveLength(0);
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#invite-paste')!.value).toBe('xmpp:bob@x?roster;preauth=Q');
        el.shadowRoot!.querySelector<HTMLFormElement>('form')!.requestSubmit();
        transport.answer('roster', 'acceptInvite', 'bob@x');
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.accepted')!.textContent).toBe('Contact request sent to bob@x.');
        el.remove();
    });
});

describe('the new chat picker', () => {
    it('trims a JID down to its bare, lower-case form, and judges it plausible', () => {
        expect(bareJid('  Bob@Example.org/phone ')).toBe('bob@example.org');
        expect(bareJid('room@muc.x?join')).toBe('room@muc.x');
        expect(plausibleJid('bob@example.org')).toBe(true);
        expect(plausibleJid('bob')).toBe(false);
        expect(plausibleJid('a@b@c')).toBe(false);
    });

    async function mounted() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-picker');
        el.mode = 'new-chat';
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const type = async (id: string, value: string) => {
            const input = el.shadowRoot!.querySelector<HTMLInputElement>(id)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        return { transport, el, open, type };
    }

    it('adds the contact and opens the chat from the address row', async () => {
        const { transport, el, open, type } = await mounted();
        const start = el.shadowRoot!.querySelector<HTMLButtonElement>('.start')!;
        expect(start.disabled).toBe(true);
        expect(el.shadowRoot!.querySelector('.picker-address')).toBeNull();
        await type('#new-chat-jid', 'Bob@Example.org');
        // The typed address is the first row, chosen, and the tick sits inside it.
        const row = el.shadowRoot!.querySelector<HTMLButtonElement>('.picker-list li:first-child .picker-address')!;
        expect(row.getAttribute('aria-pressed')).toBe('true');
        expect(row.querySelector('.name')!.textContent).toBe('Start a chat with Bob@Example.org');
        expect(row.querySelector('.resolution')!.textContent).toBe('bob@example.org');
        expect(el.shadowRoot!.querySelector('.picker-list li:first-child #new-chat-add')).not.toBeNull();
        expect(start.disabled).toBe(false);
        let closed = 0;
        el.addEventListener('close', () => closed++);
        el.shadowRoot!.querySelector<HTMLFormElement>('form')!.requestSubmit();
        // The picker also read the account's lists; what matters is the one roster frame.
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'bob@example.org' }]);
        expect(open).toHaveBeenCalledWith('bob@example.org');
        expect(closed).toBe(1);
        el.remove();
    });

    it('opens the chat without touching the roster when the tick is off', async () => {
        const { transport, el, open, type } = await mounted();
        await type('#new-chat-jid', 'bob@example.org');
        const tick = el.shadowRoot!.querySelector<HTMLInputElement>('#new-chat-add')!;
        tick.checked = false;
        tick.dispatchEvent(new Event('change'));
        el.shadowRoot!.querySelector<HTMLFormElement>('form')!.requestSubmit();
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(open).toHaveBeenCalledWith('bob@example.org');
        el.remove();
    });

    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

    it('resolves a Matrix address through tacky, shows where it leads, and starts with matrix chat', async () => {
        const { transport, el, open, type } = await mounted();
        const root = el.shadowRoot!;
        const start = root.querySelector<HTMLButtonElement>('.start')!;
        await type('#new-chat-jid', '@alice:matrix.org');
        expect(start.disabled).toBe(true);
        expect(root.querySelector('.resolution')!.textContent).toContain('Looking up');
        await wait(300);
        expect(transport.calls('gateway', 'resolve')[0]![0]).toEqual({ acc: ACC, address: '@alice:matrix.org' });
        transport.answer('gateway', 'resolve', {
            kind: 'matrix',
            jid: 'alice%matrix.org@matrix.another.im',
            gateway: 'matrix.another.im',
            label: 'Alice on Matrix',
            ok: true,
            error: '',
        });
        await flush();
        await el.updateComplete;
        const shown = root.querySelector('.resolution')!;
        expect(shown.textContent).toContain('Alice on Matrix via matrix.another.im');
        expect(shown.querySelector('[data-icon]')!.getAttribute('data-icon')).toBe('matrix');
        expect(start.disabled).toBe(false);
        // A Matrix peer is never a roster subscription: no tick to offer.
        expect(root.querySelector('#new-chat-add')).toBeNull();

        let closed = 0;
        el.addEventListener('close', () => closed++);
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await flush();
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(transport.calls('matrix', 'chat')[0]![0]).toEqual({ acc: ACC, id: '@alice:matrix.org' });
        transport.answer('matrix', 'chat', 'alice%matrix.org@matrix.another.im');
        await flush();
        await flush();
        expect(open).toHaveBeenCalledWith('alice%matrix.org@matrix.another.im');
        expect(closed).toBe(1);
        el.remove();
    });

    it('joins a Matrix room with matrix join, and says when there is no gateway', async () => {
        const { transport, el, open, type } = await mounted();
        const root = el.shadowRoot!;
        await type('#new-chat-jid', '#tcl:matrix.org');
        await wait(300);
        transport.answer('gateway', 'resolve', { kind: 'matrix', jid: '', gateway: '', label: '', ok: 0, error: 'no-gateway' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.resolution')!.textContent!.trim()).toBe('No Matrix gateway on this server.');
        expect(root.querySelector('.resolution')!.classList.contains('bad')).toBe(true);
        expect(root.querySelector<HTMLButtonElement>('.start')!.disabled).toBe(true);

        // Another room, submitted before the debounce fired: asked at once.
        await type('#new-chat-jid', '#tcl:matrix.example');
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        expect(transport.calls('gateway', 'resolve')).toHaveLength(2);
        expect(transport.calls('gateway', 'resolve')[1]![0].address).toBe('#tcl:matrix.example');
        transport.answer('gateway', 'resolve', {
            kind: 'matrix',
            jid: 'tcl%matrix.example@matrix.another.im',
            gateway: 'matrix.another.im',
            label: '#tcl:matrix.example on Matrix',
            ok: true,
            error: '',
        });
        await flush();
        await flush();
        expect(transport.calls('matrix', 'join')[0]![0]).toEqual({ acc: ACC, id: '#tcl:matrix.example' });
        transport.answer('matrix', 'join', 'tcl%matrix.example@matrix.another.im?join');
        await flush();
        await flush();
        expect(open).toHaveBeenCalledWith('tcl%matrix.example@matrix.another.im?join');
        el.remove();
    });

    it('takes a phone number to the SIP gateway as a roster item', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-picker');
        el.mode = 'new-chat';
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const root = el.shadowRoot!;
        // One picker for every network: the number is an address like any other.
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New chat');
        const input = root.querySelector<HTMLInputElement>('#new-chat-jid')!;
        expect(input.getAttribute('placeholder')).toBe('Search, or type an address');
        input.value = '+372 5550 0001';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.start')!.disabled).toBe(true);
        await wait(300);
        transport.answer('gateway', 'resolve', {
            kind: 'sip',
            jid: '+37255500001@sip.another.im',
            gateway: 'sip.another.im',
            label: '+372 5550 0001 by telephone',
            ok: true,
            error: '',
        });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.resolution')!.textContent).toContain('+372 5550 0001 by telephone via sip.another.im');
        expect(root.querySelector('.resolution')!.getAttribute('data-kind')).toBe('sip');
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        expect(transport.calls('roster', 'add').map(([a]) => a)).toEqual([{ acc: ACC, jid: '+37255500001@sip.another.im' }]);
        expect(open).toHaveBeenCalledWith('+37255500001@sip.another.im');
        el.remove();
    });
});
