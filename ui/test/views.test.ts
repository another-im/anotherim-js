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
import { callSpan, clock, duration, shortJid, shortSize, sizeText, stamp } from '../src/views/format.js';
import { rowStamp } from '../src/views/chat-list.js';
import { AimCallLogRow, callDetail, callTitle, callTone } from '../src/views/call-log-row.js';
import { AimMessageRow } from '../src/views/message-row.js';
import { bubbleStyles } from '../src/views/bubble-styles.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import { callMenu } from '../src/views/chat-view.js';
import type { MenuSpec } from '../src/state/ui.js';
import '../src/views/message-row.js';
import '../src/views/data-form.js';
import { inRing, ringText } from './ring-helper.js';
import '../src/views/add-account.js';

// The connection by hand (host, port, TLS mode) is the shells'; these tests run as one.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    webSocketOnly: () => false,
}));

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

    it('shows a list-single with no value as blank, not as its first option the answers lack', async () => {
        const el = await mount(new AimDataForm());
        el.form = {
            fields: [
                {
                    var: 'lang',
                    type: 'list-single',
                    label: 'Language',
                    required: true,
                    value: [],
                    options: [
                        { label: 'English', value: 'en' },
                        { label: 'Eesti', value: 'et' },
                    ],
                },
            ],
        };
        await el.updateComplete;
        const select = el.shadowRoot!.querySelector<HTMLSelectElement>('select#f-lang')!;
        expect(select.selectedOptions[0]!.value).toBe('');
        expect(el.answers).toEqual({ lang: [] });
        // The blank entry never becomes an answer, even while it is picked.
        select.dispatchEvent(new Event('change'));
        expect(el.answers).toEqual({ lang: [] });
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
        expect(marks.querySelector('.pin svg')!.getAttribute('data-icon')).toBe('pushPin');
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
        expect(text(el)).toContain('Message retracted');
    });

    it('ranks the peer receipt above the server status', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        // '' is the server having it; 'read' is the peer's later word on it.
        el.message = { ...base, is_outgoing: true, server_status: '', remote_status: 'read' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.tick--read')).toBeTruthy();
        expect(el.shadowRoot!.querySelectorAll('.tick--read svg.tick > path')).toHaveLength(2);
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
        expect(el.shadowRoot!.querySelectorAll('.tick--delivered svg.tick > path')).toHaveLength(2);
    });

    it('marks a failed send', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = { ...base, is_outgoing: true, server_status: 'failed', fail_reason: 'delivery' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed')?.getAttribute('title')).toBe('Could not deliver');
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
        el.showNick = true;
        el.message = withImage();
        await el.updateComplete;
        const pill = el.shadowRoot!.querySelector('.bubble .reaction-foot .reaction')!;
        expect([pill.querySelector('.emoji')!.textContent, pill.querySelector('.count')!.textContent]).toEqual(['\u{1f44d}', '2']);
        expect(text(el)).toContain('y.jpg');
        expect(text(el)).toContain('2.0 KB');
        // A mouse's word on a desktop; a finger's on a touch screen (issue #251, K80).
        expect(text(el)).toContain('Click to load');
        expect(text(el)).not.toContain('Tap to load');
        expect(el.shadowRoot!.querySelector('img')).toBeNull();
    });

    it('says a file size as the viewer and the media sheet do (issue #251, K35)', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/y.jpg', { size: 2765 });
        await el.updateComplete;
        expect(text(el)).toContain('2.7 KB');
        expect(sizeText(2765)).toBe('2.7 KB');
        expect(sizeText(2765)).toBe(shortSize(2765));
    });

    it("says Tap to load on a touch screen with no mouse", async () => {
        const real = window.matchMedia.bind(window);
        const spy = vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ ...real(q), matches: /pointer:\s*coarse/.test(q) && !/any-pointer/.test(q), media: q }) as MediaQueryList);
        try {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = withImage();
            await el.updateComplete;
            expect(text(el)).toContain('Tap to load');
        } finally {
            spy.mockRestore();
        }
    });

    it('asks for an attachment when the placeholder is tapped', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage();
        await el.updateComplete;
        const asked: Array<{ url: string; mime: string }> = [];
        el.addEventListener('load-attachment', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!.click();
        expect(asked).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg', size: 2048 }]);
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
        expect(asked).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg', size: 2048 }]);
    });

    /*
     * A picture not here yet (over the auto-download cap, not fetched by
     * itself, failed, on its way) is its carried thumbnail blurred at the
     * bubble's size, the size and the download over it (Telegram-style;
     * the 32-pixel PNG a never_plain share carries, lane BT), never the
     * dark box.
     */
    describe('a picture not fetched yet: its thumbnail blurred under the download', () => {
        const TINY = 'data:image/png;base64,iVBORw0KGgo=';
        const big = (over: Partial<Attachment> = {}) =>
            withImage('aesgcm://x/big.jpg#ff', { thumb: TINY, thumb_width: 32, thumb_height: 24, size: 7 * 1024 * 1024, ...over });

        it('draws the tiny thumbnail blurred at the full box, with the size and a download over it', async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big();
            await el.updateComplete;
            const img = el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!;
            expect(img.getAttribute('src')).toBe(TINY);
            expect(img.classList.contains('shot--blur')).toBe(true);
            expect(img.closest('.shot-frame--veiled')).not.toBeNull();
            // The full 320-pixel box in the thumbnail's shape, not 32 pixels.
            expect(img.getAttribute('style')).toContain('width: 320px');
            expect(img.getAttribute('style')).toContain('aspect-ratio: 160 / 120');
            expect(el.shadowRoot!.querySelector('.shot--waiting')).toBeNull();
            const badge = el.shadowRoot!.querySelector<HTMLButtonElement>('button.fetch-badge')!;
            expect(badge.textContent).toContain('7.0 MB');
            expect(badge.getAttribute('aria-label')).toBe('Download');
        });

        it('the download asks for the picture', async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big();
            await el.updateComplete;
            const asked: Array<{ url: string }> = [];
            el.addEventListener('load-attachment', (e) => asked.push((e as CustomEvent).detail));
            el.shadowRoot!.querySelector<HTMLButtonElement>('button.fetch-badge')!.click();
            expect(asked).toEqual([{ url: 'aesgcm://x/big.jpg#ff', mime: 'image/jpeg', size: 7 * 1024 * 1024 }]);
        });

        it('stays blurred while it comes, the ring and its numbers over it', async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big();
            el.transfers = { 'aesgcm://x/big.jpg#ff': { state: 'active', loaded: 50, total: 100, src: '', width: 0, height: 0, error: '' } };
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('img.shot.shot--blur')?.getAttribute('src')).toBe(TINY);
            expect(el.shadowRoot!.querySelector('.shot-frame .veil--fetch aim-transfer-ring')).not.toBeNull();
            expect(await ringText(el.shadowRoot)).toBe('50 B / 100 B · 50%');
            expect((await inRing(el.shadowRoot, '[role=progressbar]'))?.getAttribute('aria-valuenow')).toBe('50');
            expect(el.shadowRoot!.querySelector('.shot-frame > progress')).toBeNull();
            expect(el.shadowRoot!.querySelector('.fetch-badge')).toBeNull();
        });

        it('after a failure it offers to try again, the reason in its title', async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big();
            el.transfers = { 'aesgcm://x/big.jpg#ff': { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: 'HTTP 404' } };
            await el.updateComplete;
            const badge = el.shadowRoot!.querySelector<HTMLButtonElement>('button.fetch-badge')!;
            expect(badge.textContent).toContain('Try again');
            expect(badge.title).toBe('HTTP 404');
            expect(el.shadowRoot!.querySelector('img.shot--blur')).not.toBeNull();
        });

        it('is sharp, with nothing over it, once it is here', async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big();
            el.transfers = { 'aesgcm://x/big.jpg#ff': { state: 'done', loaded: 9, total: 9, src: 'blob:shot', width: 640, height: 480, error: '' } };
            await el.updateComplete;
            const img = el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!;
            expect(img.getAttribute('src')).toBe('blob:shot');
            expect(img.classList.contains('shot--blur')).toBe(false);
            expect(el.shadowRoot!.querySelector('.fetch-badge, .shot-frame--veiled')).toBeNull();
        });

        it("takes the original's stated size for the box when the sender gave it", async () => {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = big({ width: 3000, height: 1000 });
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('img.shot')!.getAttribute('style')).toContain('aspect-ratio: 160 / 53');
        });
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
        expect(opened).toEqual([{ url: 'https://x/y.jpg', mime: 'image/jpeg', kind: 'image' }]);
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

    it('asks Open or Save… on a click on a fetched file\'s name, and a file not fetched has no such button', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = withImage('https://x/data.csv', { type: 'file', name: 'data.csv', mime: 'text/csv' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.attachment button.name')).toBeNull();
        el.transfers = {
            'https://x/data.csv': { state: 'done', loaded: 9, total: 9, src: 'blob:fake', width: 0, height: 0, error: '' },
        };
        await el.updateComplete;
        const asked: Array<{ url: string; name: string; mime: string }> = [];
        el.addEventListener('choose-attachment', (e) => asked.push((e as CustomEvent).detail));
        const name = el.shadowRoot!.querySelector<HTMLButtonElement>('.attachment button.name')!;
        expect(name.textContent?.trim()).toBe('data.csv');
        // Drawn in two parts, which a screen reader would read as "d ata.csv".
        expect(name.getAttribute('aria-label')).toBe('data.csv');
        name.click();
        expect(asked).toEqual([{ url: 'https://x/data.csv', name: 'data.csv', mime: 'text/csv' }]);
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
        // The ring at the card's head with the numbers (2026-12-05), no "Uploading 25%" any more.
        expect(await ringText(el.shadowRoot)).toBe('1.0 KB / 4.0 KB · 25%');
        const cancelled: Array<{ id: string }> = [];
        el.addEventListener('cancel-upload', (e) => cancelled.push((e as CustomEvent).detail));
        (await inRing(el.shadowRoot, 'button.cancel'))!.click();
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
    // only while the peer can be rung (state/call-reach.ts) -- the same rule
    // as the header's buttons, so nothing rings out to no answer.
    it('gives a call row nobody to ring back while the contact cannot take a call', async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        el.chat = { ...chat, callable: false, presence: 'available' };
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

    it('says in words how long a finished call lasted: seconds under a minute, minutes after', () => {
        expect(callSpan(0)).toBe('');
        expect(callSpan(400)).toBe('');
        expect(callSpan(1_000)).toBe('1 second');
        expect(callSpan(12_000)).toBe('12 seconds');
        expect(callSpan(60_000)).toBe('1 minute');
        expect(callSpan(125_000)).toBe('2 minutes');
        expect(callSpan(17 * 60_000 + 12_000)).toBe('17 minutes');
        expect(callSpan(3_900_000)).toBe('65 minutes');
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
    const log = (state: CallLogState, direction: CallLogDirection, video = false, duration_ms = 0) => ({
        state,
        direction,
        duration_ms,
        video,
        sid: '',
        reason: '',
    });

    it('titles every outcome the way Telegram does, video ones as video calls', () => {
        expect(callTitle(log('ended', 'out'))).toBe('Outgoing call');
        expect(callTitle(log('ended', 'in'))).toBe('Incoming call');
        expect(callTitle(log('ended', 'out', true))).toBe('Outgoing video call');
        expect(callTitle(log('ended', 'in', true))).toBe('Incoming video call');
        expect(callTitle(log('missed', 'in'))).toBe('Missed call');
        expect(callTitle(log('missed', 'in', true))).toBe('Missed video call');
        expect(callTitle(log('declined', 'in'))).toBe('Declined call');
        expect(callTitle(log('declined', 'out', true))).toBe('Declined video call');
        expect(callTitle(log('unanswered', 'out'))).toBe('Cancelled call');
        expect(callTitle(log('unanswered', 'out', true))).toBe('Cancelled video call');
        expect(callTitle(log('failed', 'out'))).toBe('Failed call');
        expect(callTitle(log('failed', 'in', true))).toBe('Failed video call');
        expect(callTitle(log('other_device', 'in'))).toBe('Answered on another device');
        expect(callTitle({ ...log('declined', 'in', true), reason: 'other_device' })).toBe('Declined on another device');
        expect(callTitle({ ...log('declined', 'out'), reason: 'other_device' })).toBe('Declined call');
        expect(callTitle({ ...log('ended', 'in'), state: 'later' as CallLogState, reason: 'busy' })).toBe('busy');
    });

    it('colours the arrow green when the call happened and red when it did not', () => {
        expect(callTone(log('ended', 'out'))).toBe('ok');
        expect(callTone(log('ended', 'in'))).toBe('ok');
        expect(callTone(log('other_device', 'in'))).toBe('ok');
        for (const s of ['missed', 'declined', 'unanswered', 'failed'] as const) expect(callTone(log(s, 'in'))).toBe('bad');
        expect(callTone({ ...log('ended', 'in'), state: 'later' as CallLogState })).toBe('dim');
    });

    it('follows the time with the length only for a call that connected', () => {
        const ts = Date.UTC(2026, 8, 18, 9, 0, 0) * 1000;
        const time = clock(ts);
        expect(callDetail(log('ended', 'out', false, 17 * 60_000 + 5_000), ts)).toBe(`${time}, 17 minutes`);
        expect(callDetail(log('ended', 'in', false, 42_000), ts)).toBe(`${time}, 42 seconds`);
        expect(callDetail(log('ended', 'in', false, 0), ts)).toBe(time);
        expect(callDetail(log('missed', 'in', false, 0), ts)).toBe(time);
        expect(callDetail(log('declined', 'out', false, 5_000), ts)).toBe(time);
    });

    it('is drawn with the message bubble’s own styles, one copy for both', () => {
        // The user, 2026-10-23: "loook at call items: they look inconssistent. use standart items".
        expect(AimCallLogRow.styles).toContain(bubbleStyles);
        expect(AimMessageRow.styles).toContain(bubbleStyles);
    });

    it('draws our call as our own bubble on the right, with an arrow going out, before our pictures gutter', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'out', duration_ms: 125_000 });
        el.gutter = true;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.row--own .bubble')).not.toBeNull();
        // The gutter on our side, after the bubble, as an own message has it.
        expect(root.querySelector('.row--own > .bubble + .gutter')).not.toBeNull();
        expect(root.querySelector('.bubble .meta .when')).not.toBeNull();
        expect(root.querySelector('.title')?.textContent).toBe('Outgoing call');
        expect(root.querySelector('.when')?.textContent).toContain('2 minutes');
        expect(root.querySelector('.arrow svg')?.getAttribute('data-icon')).toBe('callMade');
        expect(root.querySelector('.arrow')?.classList.contains('arrow--ok')).toBe(true);
    });

    it('draws their missed call on the left, with a red arrow coming in, after the pictures gutter', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'missed', direction: 'in' });
        el.gutter = true;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.row--own')).toBeNull();
        expect(root.querySelector('.row > .gutter + .bubble')).not.toBeNull();
        expect(root.querySelectorAll('.gutter')).toHaveLength(1);
        expect(root.querySelector('.title')?.textContent).toBe('Missed call');
        expect(root.querySelector('.arrow svg')?.getAttribute('data-icon')).toBe('callReceived');
        expect(root.querySelector('.arrow')?.classList.contains('arrow--bad')).toBe(true);
        expect(root.querySelector('.when')?.textContent).toBe(clock(el.message.timestamp));
    });

    it('rings back from the glyph: a phone for an audio call, the same start-call audio', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'declined', direction: 'in', video: false });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.back')).toBeNull();
        el.jid = 'pavel@another.im';
        await el.updateComplete;
        const back = el.shadowRoot!.querySelector<HTMLButtonElement>('.back')!;
        expect(back.querySelector('svg')?.getAttribute('data-icon')).toBe('call');
        expect(back.getAttribute('aria-label')).toBe('Audio call');
        const asked: Array<{ jid: string; video: boolean }> = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent<{ jid: string; video: boolean }>).detail));
        back.click();
        expect(asked).toEqual([{ jid: 'pavel@another.im', video: false }]);
    });

    it('rings back from the glyph: a camera for a video call, and asks for video', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'missed', direction: 'in', video: true });
        el.jid = 'pavel@another.im';
        await el.updateComplete;
        const back = el.shadowRoot!.querySelector<HTMLButtonElement>('.back')!;
        expect(back.querySelector('svg')?.getAttribute('data-icon')).toBe('videoCam');
        expect(back.getAttribute('aria-label')).toBe('Video call');
        const asked: Array<{ jid: string; video: boolean }> = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent<{ jid: string; video: boolean }>).detail));
        back.click();
        expect(asked).toEqual([{ jid: 'pavel@another.im', video: true }]);
    });

    it('will not ring while a call with this contact is already up', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'out', duration_ms: 5000 });
        el.jid = 'pavel@another.im';
        el.busy = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.disabled).toBe(true);
    });

    it('asks for the message menu on a right-click, as a bubble does', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'ended', direction: 'in', duration_ms: 5000 });
        await el.updateComplete;
        const asked: Array<{ key: string; long: boolean }> = [];
        el.addEventListener('message-menu', (e) => asked.push((e as CustomEvent<{ key: string; long: boolean }>).detail));
        el.shadowRoot!.querySelector('.bubble')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 5, clientY: 6 }));
        expect(asked).toEqual([{ key: `@${el.message.timestamp}`, x: 5, y: 6, long: false }]);
    });

    it('keeps the centred line, with nobody to ring back, in a room', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = logged({ state: 'missed', direction: 'in' });
        el.room = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.bubble')).toBeNull();
        expect(el.shadowRoot!.querySelector('.line.line--bad')).not.toBeNull();
        expect(text(el)).toContain('Missed call');
        expect(el.shadowRoot!.querySelector('.back')).toBeNull();
    });

    it('draws nothing at all for a message that is not a call', async () => {
        const el = await mount(document.createElement('aim-call-log-row'));
        el.message = HISTORY['pavel@another.im']![0]!;
        await el.updateComplete;
        expect(text(el)).toBe('');
    });

    it('offers only Copy on its menu: the entry is no stanza to answer, forward, pin or show', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const chat = CHATS.find((c) => !c.groupchat)!;
        const m = logged({ state: 'ended', direction: 'out', duration_ms: 125_000 });
        const items = menuItems('message', { acc: 'ann@another.im', chat, message: m }, store);
        expect(items.map((i) => i.label)).toEqual(['Copy']);
        const copied: string[] = [];
        store.ui.copy = async (s: string) => {
            copied.push(s);
        };
        items[0]!.run();
        expect(copied).toEqual([`Outgoing call\n${clock(m.timestamp)}, 2 minutes`]);
    });
});

describe('calls in the chat view', () => {
    const contact: ChatEntry = CHATS.find((c) => !c.groupchat)!;
    const room: ChatEntry = CHATS.find((c) => c.groupchat)!;

    const call = (over: Partial<Call> = {}): Call => ({
        key: 'tk-1',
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
        sasGateway: false,
        sasWeak: false,
        dtlsLocal: '',
        dtlsRemote: '',
        reconnecting: false,
        peerMuted: false,
        peerCameraOff: false,
        peerHeld: false,
        endedAt: 0,
        remoteVideoName: '',
        selfVideoName: '',
        startedAt: 0,
        endedReason: '',
        warning: '',
        remoteStream: null,
        localStream: null,
        screen: false,
        peerScreen: false,
        addVideo: false,
        canScreen: false,
        ...over,
    });

    /**
     * A store over a fake backend, its account connected (the header greys
     * the button while it is not), and the menus its ui is asked to open.
     */
    const menuStore = async () => {
        const { backend, transport } = await fakeBackend();
        const store = new Store(backend);
        // begin() wires the store's events before its first await.
        void store.begin();
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        const opened: MenuSpec[] = [];
        store.ui.subscribe((u) => {
            if (u.menu && u.menu !== opened.at(-1)) opened.push(u.menu);
        });
        return { opened, store };
    };

    /** A chat view on `menuStore`'s connected account. */
    const callView = async () => {
        const el = await mount(document.createElement('aim-chat-view'));
        const { opened, store } = await menuStore();
        el.store = store;
        el.acc = 'ann@another.im';
        return { el, opened, store };
    };

    it('offers a call to a contact as one button, whose menu has an audio and a video call', async () => {
        const { el, opened } = await callView();
        el.chat = contact;
        el.videoCalls = true;
        await el.updateComplete;
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!;
        expect(button.getAttribute('aria-haspopup')).toBe('menu');
        expect(el.shadowRoot!.querySelector('button[title="Video call"]')).toBeNull();
        button.click();
        expect(opened).toHaveLength(1);
        expect(opened[0]!.items.map((i) => [i.label, i.icon, !!i.disabled])).toEqual([
            ['Audio call', 'call', false],
            ['Video call', 'videoCam', false],
        ]);
        expect(opened[0]!.title).toBeUndefined();
    });

    it('greys the video call where the engine cannot do video, and says why', () => {
        const asked: boolean[] = [];
        const m = callMenu(false, (v) => asked.push(v));
        expect(m.items.map((i) => [i.label, !!i.disabled])).toEqual([
            ['Audio call', false],
            ['Video call', true],
        ]);
        expect(m.title).toBe('Video call');
        expect(m.subtitle).toBe("Not available with this app's call engine yet.");
        m.items[0]!.run();
        expect(asked).toEqual([false]);
    });

    // The entry's `callable` follows the peer's presence: the button comes and
    // goes with it, and an entry without the field (an older backend) offers none.
    it('offers a call only while the contact can take one', async () => {
        const { el } = await callView();
        el.videoCalls = true;
        el.chat = { ...contact, callable: false };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).toBeNull();
        el.chat = { ...contact, callable: true };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button[title="Call"]')).not.toBeNull();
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
    });

    it('the menu\'s entries name the contact and whether video was asked', async () => {
        const { el, opened } = await callView();
        el.chat = contact;
        el.videoCalls = true;
        await el.updateComplete;
        const asked: Array<{ jid: string; video: boolean }> = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent<{ jid: string; video: boolean }>).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!.click();
        opened[0]!.items[1]!.run();
        opened[0]!.items[0]!.run();
        expect(asked).toEqual([
            { jid: contact.jid, video: true },
            { jid: contact.jid, video: false },
        ]);
    });

    // The call itself is the sheet's and the dock's (call-dock.ts); the chat
    // only knows not to offer a second one.
    it('disables the call button while a call with the contact is up, and draws no card of its own', async () => {
        const { el } = await callView();
        el.chat = contact;
        el.videoCalls = true;
        el.call = call();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!.disabled).toBe(true);
        expect(el.shadowRoot!.querySelector('aim-call-card')).toBeNull();
        el.call = call({ state: 'ended' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('button[title="Call"]')!.disabled).toBe(false);
    });
});

describe('<aim-add-account>', () => {
    /** The sheet's card on its menu with the password field, with a store whose sign-in is a spy. */
    async function jabber() {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.spyOn(store, 'signIn').mockImplementation(() => undefined);
        const el = await mount(document.createElement('aim-add-account'));
        el.store = store;
        el.stage = 'menu';
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        const root = card.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.use-password')?.click();
        await card.updateComplete;
        const type = (id: string, value: string) => {
            const input = root.querySelector(id) as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event('input'));
        };
        const submit = () => root.querySelector('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        /** Provider, then back to the menu with what was set there. */
        const provider = async (set: () => Promise<void> | void) => {
            root.querySelector<HTMLButtonElement>('.change-provider')!.click();
            await card.updateComplete;
            await set();
            await card.updateComplete;
            root.querySelector('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await card.updateComplete;
        };
        return { el, card, root, store, type, submit, provider };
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

    it('takes the WebSocket URL on the provider screen and sends it with the sign-in', async () => {
        const { el, card, root, store, type, submit, provider } = await jabber();
        expect(root.querySelector('#ws')).toBeNull();
        await provider(async () => {
            root.querySelector<HTMLButtonElement>('.advanced')!.click();
            await card.updateComplete;
            const ws = root.querySelector('#ws') as HTMLInputElement;
            expect(ws).not.toBeNull();
            type('#ws', ' wss://another.im/xmpp-websocket ');
        });
        type('#address', 'me@another.im ');
        type('#pw', 'hunter2');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', 'wss://another.im/xmpp-websocket', {
            host: '',
            port: 0,
            directTls: false,
        });
        expect(el.stage).toBe('menu');
    });

    it('sends the provider as the JID’s domain, an empty URL and no host when the connection was not set', async () => {
        const { card, root, store, type, submit } = await jabber();
        submit();
        // Nothing typed: nothing sent.
        expect(store.signIn).not.toHaveBeenCalled();
        type('#address', 'me');
        type('#pw', 'hunter2');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', '', { host: '', port: 0, directTls: false });
        expect(root.querySelector('.suffix')!.textContent).toBe('@another.im');
    });

    it('the connection by hand: host, port and encryption ride with the sign-in, the port placeholder follows the mode', async () => {
        const { card, root, store, type, submit, provider } = await jabber();
        expect(root.querySelector('#server-host')).toBeNull();
        await provider(async () => {
            root.querySelector<HTMLButtonElement>('.advanced')!.click();
            await card.updateComplete;
            const port = root.querySelector('#server-port') as HTMLInputElement;
            expect(port.placeholder).toBe('5222');
            root.querySelector<HTMLButtonElement>('.tls-direct')!.click();
            await card.updateComplete;
            expect((root.querySelector('#server-port') as HTMLInputElement).placeholder).toBe('5223');
            type('#server-host', ' xmpp.another.im ');
            type('#server-port', '15223');
        });
        type('#address', 'me@another.im');
        type('#pw', 'hunter2');
        await card.updateComplete;
        submit();
        expect(store.signIn).toHaveBeenCalledWith('me@another.im', 'hunter2', '', {
            host: 'xmpp.another.im',
            port: 15223,
            directTls: true,
        });
    });
});
