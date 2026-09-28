// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { fakeBackend } from './fake-transport.js';
import { Store } from '../src/state/store.js';
import type {
    Attachment,
    CallLogDirection,
    CallLogState,
    ChatEntry,
    DataForm,
    Message,
    MessageContent,
} from '../src/protocol/model.js';
import type { Call } from '../src/state/calls.js';
import { HISTORY, CHATS, attachment } from '../src/protocol/mock/fixtures.js';
import { AimDataForm, control } from '../src/views/data-form.js';
import { callLength, duration, shortJid, stamp } from '../src/views/format.js';
import { rowStamp } from '../src/views/chat-list.js';
import '../src/views/call-card.js';
import { callLogText } from '../src/views/call-log-row.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import '../src/views/message-row.js';
import '../src/views/data-form.js';
import '../src/views/add-account.js';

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

    it('draws list-multi as ticks, text-multi and jid-multi as blocks, a fixed field with its label, and desc', async () => {
        const el = await mount(new AimDataForm());
        el.form = {
            fields: [
                { type: 'fixed', label: 'QR code', required: false, value: ['Scan it', 'Or type the link'], options: [] },
                {
                    var: 'to',
                    type: 'list-multi',
                    label: 'Deliver to',
                    required: false,
                    value: ['online'],
                    options: [
                        { label: 'Online', value: 'online' },
                        { label: 'Everyone', value: 'all' },
                    ],
                },
                { var: 'body', type: 'text-multi', label: 'Body', desc: 'One paragraph per line.', required: true, value: [], options: [] },
                { var: 'also', type: 'jid-multi', label: 'Also to', required: false, value: [], options: [] },
            ],
        };
        await el.updateComplete;
        const root = el.shadowRoot!;
        const fixed = root.querySelector('.fixed')!;
        expect(fixed.querySelector('.label')!.textContent).toBe('QR code');
        expect([...fixed.querySelectorAll('.prose')].map((p) => p.textContent)).toEqual(['Scan it', 'Or type the link']);
        expect(root.querySelector('select#f-to')).toBeNull();
        const ticks = root.querySelectorAll<HTMLInputElement>('#f-to input[type=checkbox]');
        expect(ticks).toHaveLength(2);
        expect(ticks[0]!.checked).toBe(true);
        ticks[1]!.checked = true;
        ticks[1]!.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(el.answers.to).toEqual(['online', 'all']);
        expect(root.querySelector('#f-body + *, label[for=f-body] .desc')?.textContent).toBe('One paragraph per line.');
        const also = root.querySelector<HTMLTextAreaElement>('textarea#f-also')!;
        expect(also.placeholder).toBe('one address per line');
        also.value = 'a@x\n b@x \n\n';
        also.dispatchEvent(new Event('input'));
        const body = root.querySelector<HTMLTextAreaElement>('textarea#f-body')!;
        body.value = 'one\ntwo';
        body.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(el.answers.also).toEqual(['a@x', 'b@x']);
        expect(el.answers.body).toEqual(['one', 'two']);
    });

    it('draws a result form read-only: labels and values, the table, no controls', async () => {
        const el = await mount(new AimDataForm());
        el.form = {
            type: 'result',
            title: 'Done',
            fields: [
                { var: 'user', type: 'text-single', label: 'Username', required: true, value: ['ann'], options: [] },
                { var: 'lang', type: 'list-single', label: 'Language', required: false, value: ['et'], options: [{ label: 'Eesti', value: 'et' }] },
                { var: 'tos', type: 'boolean', label: 'Agreed', required: false, value: ['1'], options: [] },
                { var: 'note', type: 'text-single', label: 'Note', required: false, value: [], options: [] },
            ],
            reported: [{ var: 'jid', label: 'Jabber ID' }],
            items: [[{ var: 'jid', values: ['a@x'] }]],
        };
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(el.isReadOnly).toBe(true);
        expect(root.querySelector('input:not([hidden]), select, textarea')).toBeNull();
        expect([...root.querySelectorAll('.answer .values')].map((v) => v.textContent)).toEqual(['ann', 'Eesti', 'Yes', 'Not set']);
        expect(root.querySelector('.req')).toBeNull();
        expect(root.querySelector('table.result td')!.textContent).toBe('a@x');
        let submitted = 0;
        el.addEventListener('submit-form', () => submitted++);
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(submitted).toBe(0);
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

    it('previews each chat\'s newest message under its name, and the JID with no history', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = [
            {
                ...CHATS[0]!,
                last_message: {
                    ...CHATS[0]!.last_message!,
                    is_outgoing: true,
                    // A plain message: the fixture's tail is a forward, which
                    // the preview would mark as one.
                    forward_author: undefined,
                    forward_from: undefined,
                    content: { type: 'text', body: 'see you' },
                },
            },
            { ...CHATS[2]!, last_message: undefined },
        ];
        await el.updateComplete;
        const previews = [...el.shadowRoot!.querySelectorAll('.preview')].map((p) => p.textContent?.trim());
        expect(previews).toEqual(['Me: see you', 'mira@example.org']);
    });

    it('lays a row out as two lines: the name with the time, the preview with the marks', async () => {
        const el = await mount(document.createElement('aim-chat-list'));
        el.chats = [{ ...CHATS[0]!, pinned: 1, unread: 3, unread_mentions: 0 }];
        await el.updateComplete;
        const lines = [...el.shadowRoot!.querySelectorAll('li .who > .line')];
        expect(lines).toHaveLength(2);
        expect(lines[0]!.querySelector('.title .name')).not.toBeNull();
        expect(lines[0]!.querySelector('.when')!.textContent).toBe(rowStamp(CHATS[0]!.last_activity));
        expect(lines[1]!.querySelector('.preview')).not.toBeNull();
        const marks = lines[1]!.querySelector('.marks')!;
        expect(marks.querySelector('.pin svg')!.getAttribute('data-icon')).toBe('star');
        expect(marks.querySelector('.badge')!.textContent!.trim()).toBe('3');
        // Without the line's marks there is still a marks box, so the preview's width is stable.
        el.chats = [{ ...CHATS[0]!, pinned: 0, unread: 0 }];
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.marks .badge')).toBeNull();
        expect(el.shadowRoot!.querySelector('.marks .pin')).toBeNull();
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

    it('says a message was deleted instead of drawing an empty bubble', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        // A tombstone as the backend sends one: retracted, and no content.
        el.message = { ...base, retracted: true, content: undefined };
        await el.updateComplete;
        expect(text(el)).toContain('This message was deleted');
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

    const withImage = (url = 'https://x/y.jpg', over: Partial<Attachment> = {}): Message => ({
        ...base,
        reactions: { '\u{1f44d}': { reactors: ['a@b', 'c@d'], mine: true } },
        content: {
            type: 'media',
            caption: 'a duck',
            attachments: [
                attachment({ url, type: 'image', name: 'y.jpg', size: 2048, mime: 'image/jpeg', ...over }),
            ],
        },
    });

    /*
     * An image with nothing fetched shows a placeholder, and no <img src>.
     * Binding the url would be a request to a host the *sender* chose, made by
     * the markup with nobody having decided to make it -- which is the whole
     * of what the autofetch policy is for.
     */
    it('draws reactions, and an unfetched image as a placeholder', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage();
        await el.updateComplete;
        expect(text(el)).toContain('\u{1f44d} 2');
        expect(text(el)).toContain('y.jpg');
        expect(text(el)).toContain('2.0 kB');
        expect(text(el)).toContain('Tap to load');
        expect(el.shadowRoot!.querySelector('img')).toBeNull();
    });

    it('asks for an attachment when the placeholder is tapped', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage();
        await el.updateComplete;
        const asked: Array<{ url: string; mime: string }> = [];
        el.addEventListener('load-attachment', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!.click();
        expect(asked).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg' }]);
    });

    /* What is bound is the object URL the page made, never the wire url. */
    it('draws a fetched image from its object url', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('aesgcm://x/y.jpg#ff');
        el.transfers = {
            'aesgcm://x/y.jpg#ff': {
                state: 'done', loaded: 9, total: 9, src: 'blob:fake',
                width: 640, height: 480, error: '',
            },
        };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('img')?.getAttribute('src')).toBe('blob:fake');
    });

    /*
     * The whole reason SIMS is worth an envelope: a picture the message itself
     * carried is drawn before anything is fetched, so an image from outside
     * the roster is not a grey box and nothing has told the sender's host we
     * are here.
     */
    it('draws the thumbnail the message carried, with no transfer at all', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/y.jpg', {
            thumb: 'data:image/webp;base64,UklGRg==',
            thumb_width: 160,
            thumb_height: 90,
        });
        await el.updateComplete;
        const img = el.shadowRoot!.querySelector('img')!;
        expect(img.getAttribute('src')).toBe('data:image/webp;base64,UklGRg==');
        // And the box is the right shape before the real one lands.
        expect(img.getAttribute('style')).toContain('aspect-ratio: 160 / 90');
        expect(text(el)).not.toContain('Tap to load');
    });

    it('tapping the carried thumbnail asks for the full picture', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/y.jpg', { thumb: 'data:image/webp;base64,UklGRg==' });
        await el.updateComplete;
        const asked: Array<{ url: string }> = [];
        el.addEventListener('load-attachment', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector('img')!.click();
        expect(asked).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg' }]);
    });

    /*
     * The row's own url is a scaled copy, so opening it would quietly show a
     * 320-pixel version of the photograph. The shell re-derives the original.
     */
    it('asks the shell to open a fetched picture rather than its scaled copy', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/y.jpg');
        el.transfers = {
            'https://x/y.jpg': {
                state: 'done', loaded: 9, total: 9, src: 'blob:scaled',
                width: 640, height: 480, error: '',
            },
        };
        await el.updateComplete;
        const opened: Array<{ url: string }> = [];
        el.addEventListener('open-attachment', (e) => opened.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector('img')!.click();
        expect(opened).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg' }]);
    });

    /*
     * A download link does nothing in the desktop shell's webview, so the
     * card's Save is a request to whoever knows where files go.
     */
    it('asks to save a fetched file, by url and name', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/notes.pdf', { type: 'file', name: 'notes.pdf', mime: 'application/pdf' });
        el.transfers = {
            'https://x/notes.pdf': { state: 'done', loaded: 9, total: 9, src: 'blob:fake', width: 0, height: 0, error: '' },
        };
        await el.updateComplete;
        const saved: Array<{ url: string; name: string }> = [];
        el.addEventListener('save-attachment', (e) => saved.push((e as CustomEvent).detail));
        const save = el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Save…"]')!;
        expect(save.textContent?.trim()).toBe('Save');
        save.click();
        expect(saved).toEqual([{ url: 'https://x/notes.pdf', name: 'notes.pdf' }]);
    });

    it('draws a file on its way up, with a way to give up on it', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.upload = {
            id: 'up-1',
            chat: 'a@b',
            name: 'notes.pdf',
            size: 4096,
            mime: 'application/pdf',
            preview: '',
            url: '',
            loaded: 1024,
            total: 4096,
            error: '',
        };
        await el.updateComplete;
        expect(text(el)).toContain('notes.pdf');
        expect(text(el)).toContain('Uploading 25%');
        const cancelled: Array<{ id: string }> = [];
        el.addEventListener('cancel-upload', (e) => cancelled.push((e as CustomEvent).detail));
        [...el.shadowRoot!.querySelectorAll('button')].at(-1)!.click();
        expect(cancelled).toEqual([{ id: 'up-1' }]);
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
        const rows = el.shadowRoot!.querySelectorAll('aim-message-row, aim-call-log-row');
        expect(rows).toHaveLength(HISTORY[chat.jid]!.length);
        expect(el.shadowRoot!.querySelectorAll('.daybreak').length).toBeGreaterThan(0);
    });

    it('draws a call that ended as a call row rather than a bubble', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = chat;
        el.messages = HISTORY[chat.jid]!;
        await el.updateComplete;
        const calls = HISTORY[chat.jid]!.filter((m) => m.content?.type === 'call');
        expect(calls.length).toBeGreaterThan(0);
        expect(el.shadowRoot!.querySelectorAll('aim-call-log-row')).toHaveLength(calls.length);
        expect(el.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(
            HISTORY[chat.jid]!.length - calls.length,
        );
        const row = el.shadowRoot!.querySelector('aim-call-log-row')!;
        expect(row.jid).toBe(chat.jid);
        expect(row.message).toBe(calls[0]);
    });

    // The row's "Call again" hangs on its jid, and the jid is handed over
    // only while the entry says the peer can take a call -- the same flag
    // that shows the header's buttons, so nothing rings out to no answer.
    it('gives a call row nobody to ring back while the contact cannot take a call', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = { ...chat, callable: false };
        el.messages = HISTORY[chat.jid]!;
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector('aim-call-log-row')!;
        expect(row.jid).toBe('');
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.again')).toBeNull();
        el.chat = { ...chat, callable: true };
        await el.updateComplete;
        expect(row.jid).toBe(chat.jid);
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

    it('says in words how long a finished call lasted', () => {
        expect(callLength(0)).toBe('0 s');
        expect(callLength(12_000)).toBe('12 s');
        expect(callLength(125_000)).toBe('2 min 05 s');
        expect(callLength(192_000)).toBe('3 min 12 s');
        expect(callLength(3_900_000)).toBe('1 h 05 min');
    });
});

describe('<aim-call-log-row>', () => {
    const logged = (over: Partial<MessageContent>): Message => ({
        timestamp: Date.UTC(2026, 8, 18, 9, 0, 0) * 1000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: {
            type: 'call',
            state: 'ended',
            direction: 'in',
            duration_ms: 0,
            video: false,
            sid: 'c1',
            reason: '',
            ...over,
        },
    });

    it('names an outgoing call that connected, with how long it lasted', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'out', duration_ms: 125_000 });
        await el.updateComplete;
        expect(text(el)).toContain('Outgoing call · 2 min 05 s');
        expect(el.shadowRoot!.querySelector('.row--missed')).toBeNull();
        expect(el.shadowRoot!.querySelector('.glyph svg')?.getAttribute('data-icon')).toBe('call');
    });

    it('names a missed call, and marks it as the one worth noticing', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'missed', direction: 'in' });
        await el.updateComplete;
        expect(text(el)).toContain('Missed call');
        expect(el.shadowRoot!.querySelector('.row--missed')).not.toBeNull();
    });

    it('has a line for every way a call can end', () => {
        const line = (state: CallLogState, direction: CallLogDirection) =>
            callLogText({ state, direction, duration_ms: 65_000, video: false, sid: '', reason: '' });
        expect(line('ended', 'in')).toBe('Incoming call · 1 min 05 s');
        expect(line('unanswered', 'out')).toBe('No answer');
        expect(line('declined', 'in')).toBe('Call declined');
        expect(line('declined', 'out')).toBe('Call declined by contact');
        expect(line('failed', 'out')).toBe('Call failed');
        expect(line('other_device', 'in')).toBe('Answered on another device');
    });

    it('stamps the row with the time the call ended, and builds no bubble', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'in', duration_ms: 1000 });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.when')?.textContent).toMatch(/\d/);
        expect(el.shadowRoot!.querySelector('.bubble')).toBeNull();
    });

    it('rings back with the header buttons own start-call, video if the call was', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'missed', direction: 'in', video: true });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.again')).toBeNull();
        el.jid = 'pavel@another.im';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.glyph svg')?.getAttribute('data-icon')).toBe('videoCam');
        const asked: Array<{ jid: string; video: boolean }> = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent<{ jid: string; video: boolean }>).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.again')!.click();
        expect(asked).toEqual([{ jid: 'pavel@another.im', video: true }]);
    });

    it('will not ring while a call with this contact is already up', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'out', duration_ms: 5000 });
        el.jid = 'pavel@another.im';
        el.busy = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('.again')!.disabled).toBe(true);
    });

    it('draws nothing at all for a message that is not a call', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = HISTORY['pavel@another.im']![0]!;
        await el.updateComplete;
        expect(text(el)).toBe('');
    });
});

describe('calls in the chat view', () => {
    const contact: ChatEntry = CHATS.find((c) => !c.groupchat)!;
    const room: ChatEntry = CHATS.find((c) => c.groupchat)!;

    const call = (over: Partial<Call> = {}): Call => ({
        sid: 'tk-1',
        acc: 'ann@another.im',
        peer: contact.jid,
        direction: 'incoming',
        state: 'ringing',
        video: false,
        muted: false,
        cameraOff: false,
        encryption: 'none',
        trust: '',
        sas: [],
        startedAt: 0,
        endedReason: '',
        warning: '',
        remoteStream: null,
        localStream: null,
        ...over,
    });

    it('offers a call to a contact, and a video call only where the page owns the media', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = contact;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).toBeNull();
        el.videoCalls = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).not.toBeNull();
    });

    // The entry's `callable` follows the peer's presence: the buttons come and
    // go with it, and an entry without the field (an older backend) offers none.
    it('offers a call only while the contact can take one', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.videoCalls = true;
        el.chat = { ...contact, callable: false };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).toBeNull();
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).toBeNull();
        el.chat = { ...contact, callable: true };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).not.toBeNull();
        const { callable: _absent, ...older } = contact;
        el.chat = older;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).toBeNull();
    });

    it('has no one to ring in a room', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = room;
        el.videoCalls = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).toBeNull();
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).toBeNull();
    });

    it('a tap on the call button names the contact and whether video was asked', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = contact;
        el.videoCalls = true;
        await el.updateComplete;
        const asked: Array<{ jid: string; video: boolean }> = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent<{ jid: string; video: boolean }>).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Video call"]')!.click();
        el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!.click();
        expect(asked).toEqual([
            { jid: contact.jid, video: true },
            { jid: contact.jid, video: false },
        ]);
    });

    it('draws the call under the header, and its buttons are disabled meanwhile', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = contact;
        el.call = call();
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-call-card')!;
        expect(card).not.toBeNull();
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!.disabled).toBe(true);
        await card.updateComplete;
        expect(text(card)).toContain('Incoming call');
    });

    it('routes a card action out with the sid', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = contact;
        el.call = call();
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-call-card')!;
        await card.updateComplete;
        const got: Array<{ sid: string; action: string }> = [];
        el.addEventListener('call-action', (e) => got.push((e as CustomEvent<{ sid: string; action: string }>).detail));
        card.shadowRoot!.querySelector<HTMLButtonElement>('.action--accept')!.click();
        expect(got).toEqual([{ sid: 'tk-1', action: 'accept' }]);
    });

    it('an active video call gets a stage with the peer and the self-view', async () => {
        const el = await mount(document.createElement('aim-call-card'));
        el.peer = contact.jid;
        el.callState = 'active';
        el.video = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.stage video')).toHaveLength(2);
        expect(el.shadowRoot!.querySelector('audio')).toBeNull();
        expect(el.shadowRoot!.querySelector('.action--camera')).not.toBeNull();
        el.cameraOff = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLVideoElement>('.self')!.hidden).toBe(true);
    });

    it('an audio call plays through a hidden audio element and offers no camera', async () => {
        const el = await mount(document.createElement('aim-call-card'));
        el.peer = contact.jid;
        el.callState = 'active';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.stage')).toBeNull();
        expect(el.shadowRoot!.querySelector('audio')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.action--camera')).toBeNull();
    });

    it('shows a warning under the status without changing the state', async () => {
        const el = await mount(document.createElement('aim-call-card'));
        el.peer = contact.jid;
        el.callState = 'active';
        el.warning = 'media path interrupted';
        await el.updateComplete;
        expect(text(el)).toContain('media path interrupted');
        expect(el.shadowRoot!.querySelector('.action--hangup')).not.toBeNull();
    });

    it('wears a lock only once the fingerprint was opened with OMEMO, coloured by trust', async () => {
        const el = await mount(document.createElement('aim-call-card'));
        el.peer = contact.jid;
        el.callState = 'active';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.lock')).toBeNull();
        el.encryption = 'omemo';
        el.trust = 'undecided';
        await el.updateComplete;
        const lock = el.shadowRoot!.querySelector<HTMLElement>('.lock')!;
        expect(lock.classList.contains('lock--unverified')).toBe(true);
        expect(lock.title).toContain('not verified yet');
        el.trust = 'trusted';
        await el.updateComplete;
        const verified = el.shadowRoot!.querySelector<HTMLElement>('.lock')!;
        expect(verified.classList.contains('lock--unverified')).toBe(false);
        expect(verified.title).toContain('trusted OMEMO key');
    });
});

describe('<aim-add-account>', () => {
    /** The sheet's card on the Jabber screen, with a store whose sign-in is a spy. */
    async function jabber() {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.spyOn(store, 'signIn').mockImplementation(() => undefined);
        const el = await mount(document.createElement('aim-add-account'));
        el.store = store;
        el.stage = 'jabber';
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        const root = card.shadowRoot!;
        const type = (id: string, value: string) => {
            const input = root.querySelector(id) as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event('input'));
        };
        const submit = () => root.querySelector('form.jabber')!.dispatchEvent(new Event('submit', { cancelable: true }));
        return { el, card, root, store, type, submit };
    }

    it('is the sign-in card in a sheet, with a Back that closes it', async () => {
        const el = await mount(document.createElement('aim-add-account'));
        const card = el.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        expect(card.closable).toBe(true);
        const closed: unknown[] = [];
        el.addEventListener('cancel-form', () => closed.push(1));
        card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        expect(closed).toHaveLength(1);
    });

    it('folds the WebSocket URL under the connection settings and sends it with the sign-in', async () => {
        const { el, card, root, store, type, submit } = await jabber();
        expect(root.querySelector('#ws')).toBeNull();
        (root.querySelector('.custom-server') as HTMLButtonElement).click();
        await card.updateComplete;
        const ws = root.querySelector('#ws') as HTMLInputElement;
        expect(ws).not.toBeNull();
        expect(ws.placeholder).toBe('wss://example.org/xmpp-websocket');
        type('#username', 'me@another.im ');
        type('#pw', 'hunter2');
        type('#ws', ' wss://another.im/xmpp-websocket ');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', 'wss://another.im/xmpp-websocket', {
            host: '',
            port: 0,
            directTls: false,
        });
        expect(el.stage).toBe('jabber');
    });

    it('sends the chosen server as the JID’s domain, an empty URL and no host when the fold was not opened', async () => {
        const { card, root, store, type, submit } = await jabber();
        submit();
        // Nothing typed: nothing sent.
        expect(store.signIn).not.toHaveBeenCalled();
        type('#username', 'me');
        type('#pw', 'hunter2');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', '', { host: '', port: 0, directTls: false });
        expect(root.querySelector('.suffix')!.textContent).toBe('@another.im');
    });

    it('folds the custom server: host, port and encryption ride with the sign-in, the port placeholder follows the mode', async () => {
        const { card, root, store, type, submit } = await jabber();
        expect(root.querySelector('#server-host')).toBeNull();
        (root.querySelector('.custom-server') as HTMLButtonElement).click();
        await card.updateComplete;
        const port = root.querySelector('#server-port') as HTMLInputElement;
        expect(port.placeholder).toBe('5222');
        const tls = root.querySelector('#server-tls') as HTMLSelectElement;
        tls.value = 'direct';
        tls.dispatchEvent(new Event('change'));
        await card.updateComplete;
        expect(port.placeholder).toBe('5223');
        type('#username', 'me@another.im');
        type('#pw', 'hunter2');
        type('#server-host', ' xmpp.another.im ');
        type('#server-port', '15223');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', '', {
            host: 'xmpp.another.im',
            port: 15223,
            directTls: true,
        });
    });
});
