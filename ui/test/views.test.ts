// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ChatEntry, DataForm, Message } from '../src/protocol/model.js';
import { HISTORY, CHATS } from '../src/protocol/mock/fixtures.js';
import { AimDataForm, control } from '../src/views/data-form.js';
import { duration } from '../src/views/call-card.js';
import { shortJid, stamp } from '../src/views/format.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import '../src/views/message-row.js';
import '../src/views/data-form.js';

/** Mount an element, let lit render, and hand back its shadow root's text. */
async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('field type -> control', () => {
    it('follows the mapping in DataForm.qml', () => {
        expect(control('fixed')).toBe('prose');
        expect(control('boolean')).toBe('tick');
        expect(control('text-multi')).toBe('block');
        expect(control('list-single')).toBe('choice');
        expect(control('list-multi')).toBe('ticks');
        expect(control('text-single')).toBe('line');
        expect(control('text-private')).toBe('line');
        expect(control('jid-single')).toBe('line');
    });

    it('draws an unknown type as a line rather than refusing the form', () => {
        expect(control('something-new')).toBe('line');
    });
});

describe('<aim-data-form>', () => {
    const form: DataForm = {
        title: 'Register',
        fields: [
            { type: 'fixed', label: '', required: false, value: ['Read this first.'], options: [] },
            { name: 'user', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
            { name: 'pw', type: 'text-private', label: 'Password', required: true, value: [], options: [] },
            {
                name: 'lang',
                type: 'list-single',
                label: 'Language',
                required: false,
                value: ['en'],
                options: [
                    { label: 'English', value: 'en' },
                    { label: 'Eesti', value: 'et' },
                ],
            },
            { name: 'tos', type: 'boolean', label: 'I agree', required: true, value: ['0'], options: [] },
        ],
    };

    it('renders one control per field, of the right kind', async () => {
        const el = await mount(new AimDataForm());
        el.form = form;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.prose')?.textContent).toBe('Read this first.');
        expect(root.querySelector<HTMLInputElement>('#f-user')?.type).toBe('text');
        expect(root.querySelector<HTMLInputElement>('#f-pw')?.type).toBe('password');
        expect(root.querySelector('select#f-lang')).toBeTruthy();
        expect(root.querySelectorAll('select#f-lang option')).toHaveLength(2);
        expect(root.querySelector<HTMLInputElement>('#f-tos')?.type).toBe('checkbox');
    });

    it('seeds answers from what the server pre-filled', async () => {
        const el = await mount(new AimDataForm());
        el.form = form;
        await el.updateComplete;
        expect(el.answers).toEqual({ user: [], pw: [], lang: ['en'], tos: ['0'] });
    });

    it('asks for a new password, not the saved one', async () => {
        const el = await mount(new AimDataForm());
        el.form = form;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('#f-pw')?.getAttribute('autocomplete')).toBe('new-password');
    });

    it('refuses to submit while a required field is blank, and says which', async () => {
        const el = await mount(new AimDataForm());
        el.form = form;
        await el.updateComplete;
        let submitted = 0;
        let incomplete: string[] = [];
        el.addEventListener('submit-form', () => submitted++);
        el.addEventListener('incomplete', (e) => {
            incomplete = (e as CustomEvent<{ fields: DataForm['fields'] }>).detail.fields.map((f) => f.name ?? '');
        });
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(submitted).toBe(0);
        expect(incomplete).toEqual(['user', 'pw', 'tos']);
    });

    it('submits the answers once every required field is filled', async () => {
        const el = await mount(new AimDataForm());
        el.form = form;
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = (sel: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
        };
        type('#f-user', 'ann');
        type('#f-pw', 'hunter2');
        const tick = root.querySelector<HTMLInputElement>('#f-tos')!;
        tick.checked = true;
        tick.dispatchEvent(new Event('change'));
        await el.updateComplete;

        let values: Record<string, string[]> | null = null;
        el.addEventListener('submit-form', (e) => {
            values = (e as CustomEvent<{ values: Record<string, string[]> }>).detail.values;
        });
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(values).toEqual({ user: ['ann'], pw: ['hunter2'], lang: ['en'], tos: ['1'] });
    });
});

describe('<aim-chat-list>', () => {
    it('draws a row per chat with its unread badge', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = CHATS;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(CHATS.length);
        expect(el.shadowRoot!.querySelectorAll('.badge')).toHaveLength(2);
        expect(el.shadowRoot!.querySelector('.badge--mention')).toBeTruthy();
    });

    it('filters by name and by JID', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = CHATS;
        await el.updateComplete;
        const search = el.shadowRoot!.querySelector<HTMLInputElement>('#chat-filter')!;
        search.value = 'mira';
        search.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(1);
        expect(text(el)).toContain('Mira');
    });

    it('reports the JID that was clicked', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = CHATS;
        await el.updateComplete;
        let opened = '';
        el.addEventListener('open-chat', (e) => (opened = (e as CustomEvent<{ jid: string }>).detail.jid));
        el.shadowRoot!.querySelector<HTMLButtonElement>('li button')!.click();
        expect(opened).toBe(CHATS[0]!.jid);
    });
});

describe('<aim-message-row>', () => {
    const base: Message = HISTORY['pavel@another.im']![0]!;

    it('puts an own message on the right and a peer message on the left', async () => {
        const mine = await mount(document.createElement('aim-message-row'));
        mine.message = { ...base, is_outgoing: true };
        await mine.updateComplete;
        expect(mine.shadowRoot!.querySelector('.row--own')).toBeTruthy();

        const theirs = await mount(document.createElement('aim-message-row'));
        theirs.message = base;
        await theirs.updateComplete;
        expect(theirs.shadowRoot!.querySelector('.row--own')).toBeFalsy();
    });

    it('says a message was retracted instead of drawing an empty bubble', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        // A tombstone as the backend sends one: retracted, and no content.
        el.message = { ...base, retracted: true, content: undefined };
        await el.updateComplete;
        expect(text(el)).toContain('retracted');
    });

    it('ranks the peer receipt above the server status', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        // '' is the server having it; 'read' is the peer's later word on it.
        el.message = { ...base, is_outgoing: true, server_status: '', remote_status: 'read' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.tick--read')).toBeTruthy();
    });

    // The four values in message.tcl's header, and nothing else. '' is the
    // success case -- every carbon and every archived row carries it, and
    // reading it as "not one of the good ones" put a Sending ellipsis under
    // the entire history.
    it('reads an empty server status as sent, not as sending', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: '', remote_status: '' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[title="Sent"]')).toBeTruthy();
        expect(el.shadowRoot!.querySelector('[title="Sending"]')).toBeFalsy();
    });

    it('reads a missing server status the same way', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: undefined };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[title="Sent"]')).toBeTruthy();
    });

    it('shows a message still in flight as sending', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: 'pending' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[title="Sending"]')).toBeTruthy();
    });

    it('names an upload in flight as uploading', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: 'uploading' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[title="Uploading"]')).toBeTruthy();
    });

    it('draws the peer receipt for the only value it has', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: '', remote_status: 'delivered' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[title="Delivered"]')).toBeTruthy();
    });

    it('marks a failed send', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: 'failed', fail_reason: 'no route' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed')?.getAttribute('title')).toBe('no route');
    });

    it('draws reactions and attachments', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = {
            ...base,
            reactions: { '\u{1f44d}': { reactors: ['a@b', 'c@d'], mine: true } },
            content: {
                type: 'media',
                caption: 'a duck',
                attachments: [
                    { url: 'https://x/y.jpg', path: '', type: 'image', name: 'y.jpg', size: 2048, mime: 'image/jpeg' },
                ],
            },
        };
        await el.updateComplete;
        expect(text(el)).toContain('\u{1f44d} 2');
        expect(text(el)).toContain('y.jpg');
        expect(text(el)).toContain('2.0 kB');
    });

    it('shows a nickname only in a groupchat', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, nick: 'pavel' };
        el.showNick = false;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.nick')).toBeFalsy();
        el.showNick = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.nick')?.textContent).toBe('pavel');
    });
});

describe('<aim-chat-view>', () => {
    const chat: ChatEntry = CHATS[0]!;

    it('invites the reader to pick a chat when none is open', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        await el.updateComplete;
        expect(text(el)).toContain('Pick a conversation');
    });

    it('draws one row per message, under a day heading', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = chat;
        el.messages = HISTORY[chat.jid]!;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(HISTORY[chat.jid]!.length);
        expect(el.shadowRoot!.querySelectorAll('.daybreak').length).toBeGreaterThan(0);
    });

    it('reports what was typed into the composer', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = chat;
        el.messages = [];
        await el.updateComplete;
        let body = '';
        el.addEventListener('send-message', (e) => (body = (e as CustomEvent<{ body: string }>).detail.body));
        const composer = el.shadowRoot!.querySelector('aim-composer')!;
        await composer.updateComplete;
        const area = composer.shadowRoot!.querySelector('textarea')!;
        area.value = 'hello there';
        area.dispatchEvent(new Event('input'));
        await composer.updateComplete;
        composer.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(body).toBe('hello there');
    });
});

describe('formatting', () => {
    it('shortens a JID to the part a human reads', () => {
        expect(shortJid('pavel@another.im')).toBe('pavel');
        expect(shortJid('room@conf.example.org/nick')).toBe('room');
        expect(shortJid('another.im')).toBe('another.im');
    });

    it('stamps today as a time and older days by name or date', () => {
        const now = Date.UTC(2026, 8, 18, 12, 0, 0);
        expect(stamp(now - 3_600_000, now)).toMatch(/\d/);
        expect(stamp(0, now)).toBe('');
    });

    it('formats a call duration as m:ss, and h:mm:ss past an hour', () => {
        expect(duration(0)).toBe('0:00');
        expect(duration(65_000)).toBe('1:05');
        expect(duration(3_725_000)).toBe('1:02:05');
    });
});
