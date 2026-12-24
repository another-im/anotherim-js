// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_PRESS_MS } from '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import type { MentionSource } from '../src/state/mentions.js';
import { pointer, stubAudioLevel, stubMedia } from './views1-cov-helpers.js';

/*
 * The composer's corners the other composer tests leave: the record
 * button's slide to lock (a video message's words for it), its level ring,
 * a slide that has not gone far enough, the pointer taken away, Esc, a
 * microphone that opened after the press was let go; the bot commands' and
 * the @-picker's own keys; the paperclip's menu; a host clipboard that
 * cannot be read; a file dragged over; and a browser that keeps no storage.
 */

const MODE = 'anotherim.composer.recordMode';

async function composer(set: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, { voice: true, video: true, ...set });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const q = <T extends Element = HTMLElement>(el: AimComposer, sel: string) => el.shadowRoot!.querySelector<T>(sel);
const mic = (el: AimComposer) => q<HTMLButtonElement>(el, '.mic')!;
const area = (el: AimComposer) => q<HTMLTextAreaElement>(el, 'textarea')!;

/** Hold the record button past a tap; the recorder starts. */
async function hold(el: AimComposer, at: { x?: number; y?: number } = {}) {
    pointer(mic(el), 'pointerdown', at);
    await vi.advanceTimersByTimeAsync(300);
    await el.updateComplete;
}

function key(target: Element, k: string, init: KeyboardEventInit = {}, type = 'keydown') {
    const e = new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, composed: true, ...init });
    target.dispatchEvent(e);
    return e;
}

async function typed(el: AimComposer, text: string) {
    const a = area(el);
    a.value = text;
    a.setSelectionRange(text.length, text.length);
    a.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
        localStorage.removeItem(MODE);
    } catch {
        // No storage: the mode starts at voice all the same.
    }
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the record button, held', () => {
    it('locks a video message on a slide up: its words say video, and the arrow sends it', async () => {
        stubMedia();
        localStorage.setItem(MODE, 'video');
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('video-note', sent);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        await hold(el, { x: 100, y: 200 });
        expect(q(el, '.recording .hint')!.textContent).toBe('Release to send, slide up to lock, slide away to cancel');

        // A little way up: not locked yet, the lock drawn rising.
        pointer(mic(el), 'pointermove', { x: 100, y: 170 });
        await el.updateComplete;
        expect(mic(el).getAttribute('aria-label')).toBe('Recording a video message');

        // Up past the lock: hands free, and the button sends.
        pointer(mic(el), 'pointermove', { x: 100, y: 100 });
        await el.updateComplete;
        expect(q(el, '.recording .hint')!.textContent).toBe('Recording a video message');
        expect(mic(el).getAttribute('aria-label')).toBe('Send the video message');
        expect(mic(el).querySelector('svg')!.getAttribute('data-icon')).toBe('send');

        // The release of the press that locked it sends nothing.
        pointer(mic(el), 'pointerup', { x: 100, y: 100 });
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).not.toHaveBeenCalled();
        expect(q(el, '.recording')).not.toBeNull();

        // A press on the arrow sends it.
        now.mockReturnValue(t0 + 3000);
        pointer(mic(el), 'pointerdown');
        pointer(mic(el), 'pointerup');
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveBeenCalledOnce();
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
    });

    it('names the chat it was begun in, whichever is open at Send, and asks that chat’s questions', async () => {
        stubMedia();
        const a = { acc: 'ann@another.im', jid: 'a@another.im' };
        const gates = { chatRef: a, sendGate: vi.fn(async () => true), fileGate: vi.fn(async () => true) };
        const el = await composer(gates);
        const sent = vi.fn();
        el.addEventListener('voice-note', (e) => sent((e as CustomEvent).detail.to));
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        await hold(el, { x: 100, y: 200 });
        pointer(mic(el), 'pointermove', { x: 100, y: 100 });
        pointer(mic(el), 'pointerup', { x: 100, y: 100 });
        // Another chat is opened: the same composer stands under it.
        const other = { sendGate: vi.fn(async () => true), fileGate: vi.fn(async () => true) };
        Object.assign(el, { chatRef: { ...a, jid: 'b@another.im' }, ...other });
        await el.updateComplete;
        expect(q(el, '.recording')).not.toBeNull();
        now.mockReturnValue(t0 + 3000);
        pointer(mic(el), 'pointerdown');
        pointer(mic(el), 'pointerup');
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveBeenCalledExactlyOnceWith(a);
        expect(gates.sendGate).toHaveBeenCalledOnce();
        expect(gates.fileGate).toHaveBeenCalledOnce();
        expect(other.sendGate).not.toHaveBeenCalled();
        expect(other.fileGate).not.toHaveBeenCalled();
    });

    it('a Send that asked first does not send what stands in the chat opened meanwhile', async () => {
        const a = { acc: 'ann@another.im', jid: 'a@another.im' };
        let answer!: (yes: boolean) => void;
        const sendGate = () => new Promise<boolean>((r) => (answer = r));
        const el = await composer({ chatRef: a, hold: { why: 'Offline', hard: false }, sendGate, value: 'for A' });
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        q<HTMLFormElement>(el, 'form')!.requestSubmit();
        await vi.advanceTimersByTimeAsync(0);
        Object.assign(el, { chatRef: { ...a, jid: 'b@another.im' }, value: 'a draft for B' });
        await el.updateComplete;
        answer(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).not.toHaveBeenCalled();
    });

    it('draws the microphone’s level as the ring around the button', async () => {
        stubMedia();
        stubAudioLevel(0.25);
        const el = await composer();
        await hold(el);
        await vi.advanceTimersByTimeAsync(100);
        await el.updateComplete;
        // Loudness 1 (0.25 × 4), the ring a third again as large.
        expect(q(el, '.mic .ring')!.getAttribute('style')).toBe('--level:1.35');
    });

    it('drops the recording when the system takes the pointer away, and on Esc', async () => {
        const media = stubMedia();
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        await hold(el);
        expect(q(el, '.recording')).not.toBeNull();
        pointer(mic(el), 'pointercancel');
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
        expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);

        await hold(el);
        expect(q(el, '.recording')).not.toBeNull();
        const esc = key(mic(el), 'Escape');
        await el.updateComplete;
        expect(esc.defaultPrevented).toBe(false);
        expect(q(el, '.recording')).toBeNull();
        expect(sent).not.toHaveBeenCalled();
    });

    it('lets go of a microphone that opened only after the press was let go', async () => {
        const media = stubMedia({ held: true });
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        await hold(el);
        expect(media.asked).toHaveLength(1);
        pointer(mic(el), 'pointerup');
        await vi.advanceTimersByTimeAsync(0);
        media.release!();
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(media.tracks.length).toBeGreaterThan(0);
        expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
        expect(sent).not.toHaveBeenCalled();
        expect(q(el, '.recording')).toBeNull();
    });

    it('keeps Shift+Space’s release from typing, the press having switched the mode', async () => {
        const el = await composer();
        const down = key(mic(el), ' ', { shiftKey: true });
        await el.updateComplete;
        expect(down.defaultPrevented).toBe(true);
        expect(mic(el).getAttribute('aria-label')).toBe('Record a video message');
        expect(key(mic(el), ' ', { shiftKey: true }, 'keyup').defaultPrevented).toBe(true);
        expect(key(mic(el), ' ', {}, 'keyup').defaultPrevented).toBe(false);
    });
});

describe('a browser that keeps nothing', () => {
    it('starts on a voice message and still switches when storage throws', async () => {
        const denied = () => {
            throw new DOMException('denied', 'SecurityError');
        };
        vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied });
        const el = await composer();
        expect(mic(el).getAttribute('aria-label')).toBe('Record a voice message');
        pointer(mic(el), 'pointerdown');
        pointer(mic(el), 'pointerup');
        await el.updateComplete;
        expect(mic(el).getAttribute('aria-label')).toBe('Record a video message');
    });
});

describe('the bot commands’ list, from the keyboard', () => {
    const commands = [
        { command: '/start', description: 'Begin' },
        { command: '/stop', description: 'End' },
        { command: '/help', description: '' },
    ];
    const selected = (el: AimComposer) => q(el, '#command-picker [aria-selected=true] strong')?.textContent;

    it('moves with the arrows, round the ends, leaves Shift+Enter to the field and goes on Esc', async () => {
        const el = await composer({ commands });
        await typed(el, '/');
        expect(selected(el)).toBe('/start');
        // A letter is the field's: it narrows the list as it is typed.
        expect(key(area(el), 's').defaultPrevented).toBe(false);
        key(area(el), 'ArrowDown');
        await el.updateComplete;
        expect(selected(el)).toBe('/stop');
        key(area(el), 'ArrowUp');
        key(area(el), 'ArrowUp');
        await el.updateComplete;
        expect(selected(el)).toBe('/help');

        // Shift+Enter is the field's line break, not a pick.
        const shifted = key(area(el), 'Enter', { shiftKey: true });
        await el.updateComplete;
        expect(q(el, '#command-picker')).not.toBeNull();
        expect(area(el).value).toBe('/');
        expect(shifted.defaultPrevented).toBe(false);

        const esc = key(area(el), 'Escape');
        await el.updateComplete;
        expect(esc.defaultPrevented).toBe(true);
        expect(q(el, '#command-picker')).toBeNull();
        expect(area(el).value).toBe('/');
    });
});

describe('the @-picker, from the keyboard', () => {
    const source: MentionSource = {
        acc: 'ann@another.im',
        room: 'tea@rooms.example.net',
        people: () => [{ nick: 'Reed' }, { nick: 'Rowan' }],
        subscribe: () => () => {},
    };
    const lines = (el: AimComposer) => [...el.shadowRoot!.querySelectorAll('.picker li')].map((li) => li.textContent!.trim());

    it('leaves other keys to the field, and goes on Esc even with nobody matching', async () => {
        const el = await composer({ mentionSource: source });
        await typed(el, 'hi @r');
        expect(lines(el)).toHaveLength(2);
        const letter = key(area(el), 'o');
        expect(letter.defaultPrevented).toBe(false);

        // Nobody is called that: the picker stays, empty, until Esc.
        await typed(el, 'hi @zz');
        expect(q(el, '.picker')).toBeNull();
        expect(key(area(el), 'x').defaultPrevented).toBe(false);
        const esc = key(area(el), 'Escape');
        expect(esc.defaultPrevented).toBe(true);
        await el.updateComplete;
        expect(area(el).value).toBe('hi @zz');
    });

    it('follows the caret moved by the arrow keys', async () => {
        const el = await composer({ mentionSource: source });
        await typed(el, 'hi @ro and more');
        expect(q(el, '.picker')).toBeNull();
        // The caret back after "@ro": the picker comes up for it.
        area(el).setSelectionRange(6, 6);
        key(area(el), 'ArrowLeft', {}, 'keyup');
        await el.updateComplete;
        expect(lines(el)).toHaveLength(1);
        expect(lines(el)[0]).toContain('Rowan');
    });
});

describe('the paperclip, the clipboard and a drag', () => {
    it('opens the file picker on a click, menu or not', async () => {
        for (const attachMenu of [false, true]) {
            const el = await composer({ attachMenu });
            const asked = vi.fn();
            el.addEventListener('attach-menu', asked);
            const click = vi.spyOn(q<HTMLInputElement>(el, 'input[type=file]')!, 'click');
            expect(q(el, '.attach')!.getAttribute('aria-haspopup')).toBe(attachMenu ? 'menu' : null);
            q<HTMLButtonElement>(el, '.attach')!.click();
            expect(click).toHaveBeenCalledOnce();
            expect(asked).not.toHaveBeenCalled();
            el.remove();
        }
    });

    it('asks the owner for its menu on a right click, under the button; without a menu a right click does nothing', async () => {
        const el = await composer({ attachMenu: true });
        const asked = vi.fn();
        el.addEventListener('attach-menu', asked);
        const picker = q<HTMLInputElement>(el, 'input[type=file]')!;
        const click = vi.spyOn(picker, 'click');
        const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true });
        q<HTMLButtonElement>(el, '.attach')!.dispatchEvent(ctx);
        expect(ctx.defaultPrevented).toBe(true);
        expect(asked).toHaveBeenCalledOnce();
        expect(Object.keys((asked.mock.calls[0]![0] as CustomEvent).detail)).toEqual(['x', 'y', 'bottom']);
        expect(click).not.toHaveBeenCalled();
        // The menu's File opens the file picker.
        el.pickFiles();
        expect(click).toHaveBeenCalledOnce();

        const plain = await composer();
        const none = vi.fn();
        plain.addEventListener('attach-menu', none);
        q<HTMLButtonElement>(plain, '.attach')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(none).not.toHaveBeenCalled();
    });

    it('asks for its menu on a held press, and the release after it picks no file; a short press is a click', async () => {
        const el = await composer({ attachMenu: true });
        const asked = vi.fn();
        el.addEventListener('attach-menu', asked);
        const click = vi.spyOn(q<HTMLInputElement>(el, 'input[type=file]')!, 'click');
        const button = q<HTMLButtonElement>(el, '.attach')!;
        const down = () => button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        const up = () => button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));

        down();
        await vi.advanceTimersByTimeAsync(LONG_PRESS_MS + 10);
        expect(asked).toHaveBeenCalledOnce();
        // The engine's own long-press menu event after it opens nothing twice.
        button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        up();
        button.click();
        expect(asked).toHaveBeenCalledOnce();
        expect(click).not.toHaveBeenCalled();

        // The engine's menu event first: the menu once, and the release's click picks nothing.
        down();
        button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        await vi.advanceTimersByTimeAsync(LONG_PRESS_MS + 10);
        up();
        button.click();
        expect(asked).toHaveBeenCalledTimes(2);
        expect(click).not.toHaveBeenCalled();

        down();
        await vi.advanceTimersByTimeAsync(100);
        up();
        await vi.advanceTimersByTimeAsync(LONG_PRESS_MS);
        button.click();
        expect(asked).toHaveBeenCalledTimes(2);
        expect(click).toHaveBeenCalledOnce();
    });

    it('attaches nothing, and says so in the log, when the host clipboard cannot be read', async () => {
        const el = await composer();
        el.clipboardImage = async () => {
            throw new Error('no clipboard');
        };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const attached = vi.fn();
        el.addEventListener('attach', attached);
        const ev = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'clipboardData', { value: { files: [], items: [], types: [], getData: () => '' } });
        area(el).dispatchEvent(ev);
        await vi.advanceTimersByTimeAsync(0);
        expect(warn).toHaveBeenCalledWith('anotherim: the host clipboard could not be read', expect.any(Error));
        expect(attached).not.toHaveBeenCalled();
    });

    it('outlines itself while files are dragged over, not for a dragged text, and stops when they leave', async () => {
        const el = await composer();
        const form = q(el, 'form')!;
        const over = (types: string[]) => {
            const e = new Event('dragover', { bubbles: true, cancelable: true });
            Object.defineProperty(e, 'dataTransfer', { value: { types } });
            form.dispatchEvent(e);
            return e;
        };
        expect(over(['text/plain']).defaultPrevented).toBe(false);
        expect(el.hasAttribute('dragging')).toBe(false);
        expect(over(['Files']).defaultPrevented).toBe(true);
        expect(el.hasAttribute('dragging')).toBe(true);
        form.dispatchEvent(new Event('dragleave', { bubbles: true }));
        expect(el.hasAttribute('dragging')).toBe(false);
    });
});
