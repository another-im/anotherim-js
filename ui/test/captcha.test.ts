// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { CAPTCHA_LIFETIME_MS, captchas } from '../src/state/captcha.js';
import { roomGate, roomStatusLine } from '../src/state/chat-actions.js';
import { Store } from '../src/state/store.js';
import type { AimCaptchaSheet } from '../src/views/captcha-sheet.js';
import type { AimDataForm } from '../src/views/data-form.js';
import type { AimRoomGate } from '../src/views/room-gate.js';
import '../src/views/captcha-sheet.js';
import '../src/views/room-gate.js';
import '../src/views/captcha-notice.js';
import type { AimCaptchaNotice } from '../src/views/captcha-notice.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

const ACC = 'ann@another.im';
const ROOM = 'pond@conference.example';
const CID = 'sha1+abc@bob.xmpp.org';

/** A room's challenge as libtacky tells it (`captcha <Challenge>`). */
function challenge(over: Record<string, JsonValue> = {}, pow = false): Record<string, JsonValue> {
    const id = String(over.id ?? 'c1');
    return {
        acc: ACC,
        id,
        from: ROOM,
        about: `${ROOM}/ann`,
        known: true,
        text: 'Your messages are held.',
        form: {
            type: 'form',
            fields: [
                { var: 'FORM_TYPE', type: 'hidden', value: ['urn:xmpp:captcha'] },
                { var: 'from', type: 'hidden', value: [`${ROOM}/ann`] },
                { var: 'challenge', type: 'hidden', value: [id] },
                ...(pow ? [{ var: 'SHA-256', type: 'text-single', label: 'Proof of work', required: false, value: ['beef'] }] : []),
                { var: 'ocr', type: 'text-single', label: 'Enter the text you see', required: true, value: [], media: { cid: CID, type: 'image/png' } },
            ],
        },
        media: { ocr: { type: 'image/png', data: 'iVBORw0K' } },
        ...over,
    };
}

function room(over: Partial<ChatEntry> = {}): ChatEntry {
    return { jid: `${ROOM}?join`, name: 'The pond', groupchat: true, room_state: 'joining', autojoin: true, acc: ACC, ...over } as ChatEntry;
}

async function rig() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The room's name comes from the chat list.
    (store.state as { chats: ChatEntry[] }).chats = [room()];
    const ctl = captchas(store);
    return { transport, store, ctl };
}

/** The dialog for the room's challenge, drawn as <aim-overlays> would. */
async function sheet(store: Store, key = ROOM) {
    const el = document.createElement('aim-captcha-sheet') as AimCaptchaSheet;
    el.store = store;
    el.acc = ACC;
    el.key = key;
    const closed = vi.fn();
    el.addEventListener('close', closed);
    document.body.appendChild(el);
    await el.updateComplete;
    const form = () => el.shadowRoot!.querySelector<AimDataForm>('aim-data-form');
    const type = async (word: string) => {
        await form()!.updateComplete;
        const input = form()!.shadowRoot!.querySelector<HTMLInputElement>('input[name="ocr"]')!;
        input.value = word;
        input.dispatchEvent(new Event('input'));
        await form()!.updateComplete;
    };
    const button = (cls: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`button.${cls}`);
    return { el, root: el.shadowRoot!, closed, form, type, button };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('a room asks a CAPTCHA on our join', () => {
    it('opens "Verify to join <room>" with the picture and the answer box', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['captcha', { acc: ACC, key: ROOM }]]);
        expect(ctl.waiting(ACC, ROOM)).toBe(true);
        const { el, root, form } = await sheet(store);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Verify to join The pond');
        expect(root.querySelector('.unknown')).toBeNull();
        expect(root.querySelector('.text')!.textContent).toContain('Your messages are held.');
        await form()!.updateComplete;
        const img = form()!.shadowRoot!.querySelector<HTMLImageElement>('img.media')!;
        expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0K');
        expect(form()!.shadowRoot!.querySelector('input[name="ocr"]')).not.toBeNull();
        // Hidden fields are never drawn.
        expect(form()!.shadowRoot!.querySelector('input[name="challenge"]')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('button.dismiss')!.hasAttribute('autofocus')).toBe(false);
        el.remove();
    });

    it('Submit sends captcha answer with the challenge id and the typed word; accepted, the dialog closes', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { el, type, button, closed } = await sheet(store);
        await type('quack');
        button('submit')!.click();
        await el.updateComplete;
        const [args] = transport.calls('captcha', 'answer')[0]!;
        expect(args).toEqual({ acc: ACC, id: 'c1', values: { ocr: 'quack' } });
        expect(button('submit')!.disabled).toBe(true);
        transport.answer('captcha', 'answer', '');
        await flush();
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
        el.remove();
    });

    it('an empty answer is not sent', async () => {
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { el, button, root } = await sheet(store);
        button('submit')!.click();
        await el.updateComplete;
        expect(transport.calls('captcha', 'answer')).toHaveLength(0);
        expect(root.querySelector('.error')!.textContent).toContain('Fill in the required fields first.');
        el.remove();
    });

    it('a refused answer says "Wrong answer."; Try again joins anew and the next challenge takes the dialog', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { el, root, type, button, form, closed } = await sheet(store);
        await type('duck');
        button('submit')!.click();
        transport.fail('captcha', 'answer', 'No such challenge (it expired or was answered)');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.refused')!.textContent).toContain('Wrong answer.');
        expect(root.querySelector('.refused small')!.textContent).toBe('No such challenge (it expired or was answered)');
        expect(form()).toBeNull();
        expect(button('submit')).toBeNull();
        expect(ctl.waiting(ACC, ROOM)).toBe(false);
        button('again')!.click();
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM, autojoin: 1 });
        await el.updateComplete;
        expect(root.querySelector('.joining')).not.toBeNull();
        // The room asks again: the same dialog, the new form, the refusal still said.
        transport.event('captcha', 'Challenge', challenge({ id: 'c2' }));
        await el.updateComplete;
        expect(store.ui.state.sheets.filter((s) => s.kind === 'captcha')).toHaveLength(1);
        expect(form()).not.toBeNull();
        expect(root.querySelector('.refused')).not.toBeNull();
        await type('quack');
        button('submit')!.click();
        expect(transport.calls('captcha', 'answer').at(-1)![0]).toEqual({ acc: ACC, id: 'c2', values: { ocr: 'quack' } });
        expect(closed).not.toHaveBeenCalled();
        el.remove();
    });

    it('a wrong answer is said in our words, not the server\'s; the picture Try again brings has its box empty and focused', async () => {
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { el, root, type, button, form } = await sheet(store);
        await type('duck');
        button('submit')!.click();
        const why = 'The CAPTCHA verification has failed';
        transport.fail('captcha', 'answer', why, { condition: 'not-allowed', type: 'cancel', text: why });
        await flush();
        await el.updateComplete;
        const said = () => root.querySelector('.refused')!.textContent!.replace(/\s+/g, ' ').trim();
        expect(said()).toBe('The answer was wrong or came too late.');
        button('again')!.click();
        await el.updateComplete;
        transport.event('captcha', 'Challenge', challenge({ id: 'c2' }));
        await el.updateComplete;
        await form()!.updateComplete;
        expect(said()).toBe('The answer was wrong or came too late.');
        const box = form()!.shadowRoot!.querySelector<HTMLInputElement>('input[name="ocr"]')!;
        expect(box.value).toBe('');
        await vi.waitFor(() => expect(form()!.shadowRoot!.activeElement).toBe(box));
        el.remove();
    });

    it('Cancel sends captcha cancel and closes', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { button, closed } = await sheet(store);
        expect(button('dismiss')!.textContent!.trim()).toBe('Cancel');
        button('dismiss')!.click();
        await flush();
        expect(transport.calls('captcha', 'cancel').map(([a]) => a)).toEqual([{ acc: ACC, id: 'c1' }]);
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it("hides libtacky's unsolved SHA-256 field and answers the picture alone", async () => {
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', challenge({}, true));
        const { el, form, type, button } = await sheet(store);
        await form()!.updateComplete;
        const shown = form()!.shadowRoot!;
        expect(shown.querySelector('input[name="SHA-256"]')).toBeNull();
        expect(shown.textContent).not.toContain('Proof of work');
        await type('quack');
        button('submit')!.click();
        expect(transport.calls('captcha', 'answer')[0]![0]).toEqual({ acc: ACC, id: 'c1', values: { ocr: 'quack' } });
        el.remove();
    });

    it('a proof of work libtacky could not complete leaves nothing to answer: it says so, with Try again and Cancel', async () => {
        const { transport, store, ctl } = await rig();
        const fields = (challenge({}, true).form as { fields: Array<Record<string, JsonValue>> }).fields.filter((f) => f.var !== 'ocr');
        transport.event('captcha', 'Challenge', challenge({ form: { type: 'form', fields }, media: {} }));
        const { el, root, button, form, closed } = await sheet(store);
        expect(root.querySelector('.pow')!.textContent).toContain('This room’s check could not be completed.');
        expect(form()).toBeNull();
        expect(button('submit')).toBeNull();
        expect(button('dismiss')!.textContent!.trim()).toBe('Cancel');
        // Try again: the spent challenge forgotten, the room joined again.
        button('again')!.click();
        await el.updateComplete;
        expect(transport.calls('captcha', 'cancel').map(([a]) => a)).toEqual([{ acc: ACC, id: 'c1' }]);
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM, autojoin: 1 });
        expect(root.querySelector('.joining')).not.toBeNull();
        expect(button('again')!.disabled).toBe(true);
        expect(ctl.waiting(ACC, ROOM)).toBe(false);
        // The room asks anew, with a picture this time: the form is back.
        transport.event('captcha', 'Challenge', challenge({ id: 'c2' }));
        await el.updateComplete;
        expect(root.querySelector('.pow')).toBeNull();
        expect(form()).not.toBeNull();
        expect(closed).not.toHaveBeenCalled();
        el.remove();
    });

    it('Cancel on a proof of work that could not be completed sends captcha cancel', async () => {
        const { transport, store, ctl } = await rig();
        const fields = (challenge().form as { fields: Array<Record<string, JsonValue>> }).fields.filter((f) => f.var !== 'ocr');
        transport.event('captcha', 'Challenge', challenge({ form: { type: 'form', fields }, media: {} }));
        const { button, closed } = await sheet(store);
        button('dismiss')!.click();
        await flush();
        expect(transport.calls('captcha', 'cancel').map(([a]) => a)).toEqual([{ acc: ACC, id: 'c1' }]);
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('goes after its 15 minutes, saying so; the dialog closes', async () => {
        vi.useFakeTimers();
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { closed } = await sheet(store);
        await vi.advanceTimersByTimeAsync(CAPTCHA_LIFETIME_MS - 1);
        expect(ctl.get(ACC, ROOM)).toBeDefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
        expect(store.ui.state.toast).toBe('The verification to join The pond expired.');
    });

    it('goes when the room lets us in anyway', async () => {
        const { transport, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM });
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
    });

    it('goes when the join fails, ends, or the stream goes; the gate then says why with Try again, not Verify…', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { closed } = await sheet(store);
        transport.event('muc', 'Error', { acc: ACC, jid: ROOM, error: 'remote-server-timeout' });
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
        const failed = room({ room_state: 'error', room_error: 'remote-server-timeout' } as Partial<ChatEntry>);
        // libtacky does not join it again by itself then: the gate stays, for the person's own try.
        const gate = roomGate(failed, true, ctl.waiting(ACC, ROOM), undefined, undefined, ctl.asked(ACC, ROOM));
        expect(gate).toMatchObject({ failed: true });
        expect(gate!.verify).toBeUndefined();
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM });
        expect(roomGate(failed, true, false, undefined, undefined, ctl.asked(ACC, ROOM))).toBeNull();

        transport.event('captcha', 'Challenge', challenge({ id: 'c2' }));
        expect(ctl.waiting(ACC, ROOM)).toBe(true);
        transport.event('muc', 'Left', { acc: ACC, jid: ROOM, nick: 'ann' });
        expect(ctl.get(ACC, ROOM)).toBeUndefined();

        transport.event('captcha', 'Challenge', challenge({ id: 'c3' }));
        transport.event('captcha', 'Challenge', challenge({ id: 's1', from: 'bot@spam.example', known: false }));
        transport.event('captcha', 'Challenge', challenge({ id: 'o1', acc: 'bob@another.im' }));
        transport.event('conn', 'Disconnected', { acc: ACC });
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(ctl.get(ACC, 'bot@spam.example')).toBeUndefined();
        // Another account's stream is its own.
        expect(ctl.get('bob@another.im', ROOM)).toBeDefined();
        // Gone without a word to libtacky, which forgot them first.
        expect(transport.calls('captcha', 'cancel')).toHaveLength(0);
    });

    it("a refused answer's dialog stays through the room's refusal, and goes when the join after Try again fails too", async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        const { el, type, button, root, closed } = await sheet(store);
        await type('duck');
        button('submit')!.click();
        transport.fail('captcha', 'answer', 'The answer was not accepted');
        await flush();
        transport.event('muc', 'Error', { acc: ACC, jid: ROOM, error: 'not-acceptable' });
        await el.updateComplete;
        expect(root.querySelector('.refused')).not.toBeNull();
        expect(closed).not.toHaveBeenCalled();
        button('again')!.click();
        transport.event('muc', 'Error', { acc: ACC, jid: ROOM, error: 'remote-server-timeout' });
        expect(ctl.get(ACC, ROOM)).toBeUndefined();
        expect(closed).toHaveBeenCalledTimes(1);
        el.remove();
    });

    it('the room says its join waits: the row menu line and the gate with Verify…', async () => {
        const { transport, store, ctl } = await rig();
        expect(roomStatusLine(room())).toBe('Joining…');
        transport.event('captcha', 'Challenge', challenge());
        const waiting = ctl.waiting(ACC, ROOM);
        expect(roomStatusLine(room(), waiting)).toBe('Waiting for verification…');
        expect(roomGate(room(), true, waiting)).toMatchObject({ verify: true });
        expect(roomGate(room({ room_state: 'joined' }), true, waiting)).toBeNull();
        // Esc put the dialog away; the gate's Verify… brings it back.
        store.ui.closeKind('captcha');
        const gate = document.createElement('aim-room-gate') as AimRoomGate;
        gate.store = store;
        gate.acc = ACC;
        gate.jid = `${ROOM}?join`;
        gate.gate = roomGate(room(), true, waiting);
        document.body.appendChild(gate);
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('button.join')).toBeNull();
        gate.shadowRoot!.querySelector<HTMLButtonElement>('button.verify')!.click();
        expect(store.ui.isModal('captcha', { acc: ACC, key: ROOM })).toBe(true);
    });

    it('opens nothing in a window beside the main one', async () => {
        const { transport, store, ctl } = await rig();
        ctl.prompts = false;
        transport.event('captcha', 'Challenge', challenge());
        expect(ctl.get(ACC, ROOM)).toBeDefined();
        expect(store.ui.state.sheets).toHaveLength(0);
    });
});

describe('someone we are not joining asks a CAPTCHA', () => {
    it('says who asks and that it may be a trick, with the focus on Cancel', async () => {
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', challenge({ from: 'bot@spam.example', about: '', known: false, text: '' }));
        const { el, root, button } = await sheet(store, 'bot@spam.example');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Verification request');
        expect(root.querySelector('.unknown')!.textContent).toContain('You are not joining bot@spam.example. This may be a trick');
        expect(button('dismiss')!.hasAttribute('autofocus')).toBe(true);
        expect(captchas(store).waiting(ACC, 'bot@spam.example')).toBe(false);
        el.remove();
    });
});

describe('our own server asks a CAPTCHA (a stanza of ours held)', () => {
    const server = (over: Record<string, JsonValue> = {}) => challenge({ from: 'another.im', about: 'another.im', ...over });

    it('says so in its own words, not "Verify to join <server>", and holds no room', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', server());
        // Known: it opens by itself, as a room's does.
        expect(store.ui.isModal('captcha', { acc: ACC, key: 'another.im' })).toBe(true);
        const { el, root } = await sheet(store, 'another.im');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Verify for another.im');
        expect(root.querySelector('.caption')!.textContent).toContain('another.im asks you to prove you are a person before it passes on what you sent.');
        expect(root.querySelector('.unknown')).toBeNull();
        expect(ctl.waiting(ACC, 'another.im')).toBe(false);
        el.remove();
    });

    it('a proof of work it could not complete: its own words, Cancel and no Try again (there is no room to join)', async () => {
        const { transport, store } = await rig();
        const fields = (challenge().form as { fields: Array<Record<string, JsonValue>> }).fields.filter((f) => f.var !== 'ocr');
        transport.event('captcha', 'Challenge', server({ form: { type: 'form', fields }, media: {} }));
        const { el, root, button } = await sheet(store, 'another.im');
        expect(root.querySelector('.pow')!.textContent).toContain('The check another.im asks for could not be completed.');
        expect(button('again')).toBeNull();
        expect(button('dismiss')).not.toBeNull();
        el.remove();
    });

    it('expired, says the verification for the server expired', async () => {
        vi.useFakeTimers();
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', server());
        await vi.advanceTimersByTimeAsync(CAPTCHA_LIFETIME_MS);
        expect(store.ui.state.toast).toBe('The verification for another.im expired.');
    });
});

describe('a challenge from an asker we are not joining waits in a quiet notice', () => {
    const stranger = (over: Record<string, JsonValue> = {}) => challenge({ from: 'bot@spam.example', about: '', known: false, text: '', ...over });

    async function notice(store: Store) {
        const el = document.createElement('aim-captcha-notice') as AimCaptchaNotice;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('opens no dialog, however often it asks; the notice does on a click', async () => {
        const { transport, store } = await rig();
        transport.event('captcha', 'Challenge', stranger());
        expect(store.ui.state.sheets).toHaveLength(0);
        const el = await notice(store);
        const open = el.shadowRoot!.querySelector<HTMLButtonElement>('button.open')!;
        expect(open.textContent).toContain('Verification request from bot@spam.example');
        open.click();
        expect(store.ui.isModal('captcha', { acc: ACC, key: 'bot@spam.example' })).toBe(true);
        await el.updateComplete;
        // Its dialog up: the notice steps aside.
        expect(el.shadowRoot!.querySelector('button.open')).toBeNull();
        // Put away, then asked again: no dialog of itself, the notice back.
        store.ui.closeKind('captcha');
        transport.event('captcha', 'Challenge', stranger({ id: 'c2' }));
        transport.event('captcha', 'Challenge', stranger({ id: 'c3' }));
        expect(store.ui.state.sheets).toHaveLength(0);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button.open')).not.toBeNull();
        el.remove();
    });

    it('× cancels it unanswered; a second asker shows the count', async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', stranger());
        transport.event('captcha', 'Challenge', stranger({ id: 'c2', from: 'eve@spam.example' }));
        const el = await notice(store);
        expect(el.shadowRoot!.querySelector('button.open')!.textContent).toContain('eve@spam.example');
        expect(el.shadowRoot!.querySelector('button.open small')!.textContent).toBe('(2)');
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
        await el.updateComplete;
        expect(transport.calls('captcha', 'cancel').map(([a]) => a)).toEqual([{ acc: ACC, id: 'c2' }]);
        expect(ctl.get(ACC, 'eve@spam.example')).toBeUndefined();
        expect(el.shadowRoot!.querySelector('button.open')!.textContent).toContain('bot@spam.example');
        el.remove();
    });

    it("says nothing of a room's challenge, nor in a window beside the main one", async () => {
        const { transport, store, ctl } = await rig();
        transport.event('captcha', 'Challenge', challenge());
        store.ui.closeKind('captcha');
        const el = await notice(store);
        expect(el.hidden).toBe(true);
        ctl.prompts = false;
        transport.event('captcha', 'Challenge', stranger());
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button.open')).toBeNull();
        el.remove();
    });
});

describe('the mock: a room on captcha.example asks on our join', () => {
    it('emits a challenge with a picture; "duck" is refused and fails the join, "quack" lets us in', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const asked: Array<Record<string, JsonValue>> = [];
        const joined: string[] = [];
        backend.on('captcha', 'Challenge', (a) => asked.push(a as Record<string, JsonValue>));
        backend.on('muc', 'Joined', (a) => joined.push(String(a.jid)));
        const jid = 'tea@captcha.example';
        backend.notify('bookmarks', 'item', { acc: ACC, jid, autojoin: 1 });
        await vi.waitFor(() => expect(asked).toHaveLength(1), WAIT);
        const first = asked[0]!;
        expect(first).toMatchObject({ acc: ACC, from: jid, known: true });
        expect((first.media as Record<string, { data: string }>).ocr.data.length).toBeGreaterThan(10);
        await expect(backend.request('captcha', 'answer', { acc: ACC, id: first.id!, values: { ocr: 'duck' } })).rejects.toThrow(/failed/);
        backend.notify('bookmarks', 'item', { acc: ACC, jid, autojoin: 1 });
        await vi.waitFor(() => expect(asked).toHaveLength(2), WAIT);
        await backend.request('captcha', 'answer', { acc: ACC, id: asked[1]!.id!, values: { ocr: 'quack' } });
        await vi.waitFor(() => expect(joined).toContain(jid), WAIT);
    });
});
