// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../src/i18n/index.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { applyTone, loadEmoji, searchEmoji } from '../src/state/emoji.js';
import { EMOJI_RECENTS, EMOJI_RECENTS_MAX, EMOJI_TONE, emojiRecents, emojiTone, rememberEmoji } from '../src/state/emoji-recents.js';
import { reactionBar } from '../src/views/chat-actions.js';
import '../src/views/emoji-picker.js';
import '../src/views/overlays.js';
import type { AimEmojiPicker } from '../src/views/emoji-picker.js';
import type { Message } from '../src/protocol/model.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, sheetEl, until } from './views2-cov-helpers.js';

/*
 * The reaction picker (views/emoji-picker.ts, sheets/reaction-picker.ts):
 * the generated emoji and their words (a Russian word finds its emoji), the
 * skin tone rule against emoji-test's own forms, what is remembered, the
 * picker's tabs, search, tone, keys and a room's own list, and the "+" after
 * the menu's quick six reacting through `message react` as a quick one does.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

afterEach(async () => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    await setLanguage('en');
});

/** A settings stand-in: what get/set need. */
function memSettings(init: Record<string, string> = {}) {
    const m = new Map(Object.entries(init));
    return { get: (k: string, d = '') => m.get(k) ?? d, set: (k: string, v: string) => void m.set(k, v), m };
}

describe('the emoji data', () => {
    it('holds the fully-qualified emoji by group, no toned variant and no bare component', async () => {
        const data = await loadEmoji('en');
        expect(data.groups.map((g) => g.key)).toEqual(['smileys', 'people', 'nature', 'food', 'travel', 'activities', 'objects', 'symbols', 'flags']);
        const all = data.groups.flatMap((g) => g.emoji);
        expect(all.length).toBeGreaterThan(1800);
        expect(all).toContain('❤️');
        expect(all).toContain('\u{1F44D}');
        expect(all).not.toContain('\u{1F44D}\u{1F3FD}');
        expect(all).not.toContain('\u{1F3FB}');
        // Fully-qualified only: the heart with its VS16, never without.
        expect(all).not.toContain('❤');
    });

    it('finds by English words, at a word start, the name first', async () => {
        const data = await loadEmoji('en');
        expect(searchEmoji(data, 'thumbs up')[0]).toBe('\u{1F44D}');
        expect(searchEmoji(data, 'grinning')[0]).toBe('\u{1F600}');
        // "cat" is a cat, not an education or a vacation.
        const cats = searchEmoji(data, 'cat');
        expect(cats).toContain('\u{1F408}');
        expect(cats.every((e) => data.words.get(e)!.match(/[| ]cat/))).toBe(true);
        expect(searchEmoji(data, '   ')).toEqual([]);
        expect(searchEmoji(data, 'zzzqqq')).toEqual([]);
        // An emoji typed or pasted finds itself, with or without its VS16.
        expect(searchEmoji(data, '❤')[0]).toBe('❤️');
    });

    it('finds by the reader’s own language, and by English beside it', async () => {
        const ru = await loadEmoji('ru');
        expect(searchEmoji(ru, 'сердце')).toContain('❤️');
        expect(searchEmoji(ru, 'Палец ВВЕРХ')).toContain('\u{1F44D}');
        expect(searchEmoji(ru, 'thumbs')).toContain('\u{1F44D}');
        const uk = await loadEmoji('uk');
        expect(searchEmoji(uk, 'серце')).toContain('❤️');
        const es = await loadEmoji('es');
        expect(searchEmoji(es, 'corazón')).toContain('❤️');
        const et = await loadEmoji('et');
        expect(searchEmoji(et, 'süda')).toContain('❤️');
    });

    it('tones an emoji as emoji-test lists it, and leaves one that takes none', async () => {
        const data = await loadEmoji('en');
        expect(applyTone(data, '\u{1F44D}', 3)).toBe('\u{1F44D}\u{1F3FD}');
        // The VS16 after the toned code point goes.
        expect(applyTone(data, '☝️', 1)).toBe('☝\u{1F3FB}');
        // A ZWJ sequence: the tone after the person, the rest kept.
        expect(applyTone(data, '\u{1F6B6}‍➡️', 5)).toBe('\u{1F6B6}\u{1F3FF}‍➡️');
        // People holding hands: both people, the handshake between them not.
        expect(applyTone(data, '\u{1F9D1}‍\u{1F91D}‍\u{1F9D1}', 2)).toBe('\u{1F9D1}\u{1F3FC}‍\u{1F91D}‍\u{1F9D1}\u{1F3FC}');
        expect(applyTone(data, '\u{1F600}', 4)).toBe('\u{1F600}');
        expect(applyTone(data, '\u{1F44D}', 0)).toBe('\u{1F44D}');
    });
});

describe('what the picker remembers', () => {
    it('keeps the emoji picked last, newest first, once each, so many at most', () => {
        const s = memSettings();
        expect(emojiRecents(s)).toEqual([]);
        rememberEmoji(s, 'a');
        rememberEmoji(s, 'b');
        rememberEmoji(s, 'a');
        expect(emojiRecents(s)).toEqual(['a', 'b']);
        for (let i = 0; i < 40; i++) rememberEmoji(s, `x${i}`);
        expect(emojiRecents(s)).toHaveLength(EMOJI_RECENTS_MAX);
        expect(emojiRecents(s)[0]).toBe('x39');
        expect(emojiRecents(memSettings({ [EMOJI_RECENTS]: 'not json' }))).toEqual([]);
        expect(emojiRecents(memSettings({ [EMOJI_RECENTS]: '[1, "", "ok"]' }))).toEqual(['ok']);
    });

    it('reads a tone 0-5 and nothing else', () => {
        expect(emojiTone(memSettings())).toBe(0);
        expect(emojiTone(memSettings({ [EMOJI_TONE]: '3' }))).toBe(3);
        expect(emojiTone(memSettings({ [EMOJI_TONE]: '9' }))).toBe(0);
        expect(emojiTone(memSettings({ [EMOJI_TONE]: 'x' }))).toBe(0);
    });
});

async function rigged() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
    vi.spyOn(store.settings, 'load').mockResolvedValue();
    return { transport, store };
}

async function picker(set: (el: AimEmojiPicker) => void = () => undefined) {
    const { transport, store } = await rigged();
    const el = document.createElement('aim-emoji-picker') as AimEmojiPicker;
    el.store = store;
    set(el);
    document.body.appendChild(el);
    const root = el.shadowRoot ?? (await el.updateComplete, el.shadowRoot!);
    await until(() => !!root.querySelector('.grid'));
    await el.updateComplete;
    const picks: string[] = [];
    el.addEventListener('pick', (e) => picks.push((e as CustomEvent<{ emoji: string }>).detail.emoji));
    const cells = () => [...root.querySelectorAll<HTMLButtonElement>('.grid button')];
    const tabs = () => [...root.querySelectorAll<HTMLButtonElement>('.tabs [role=tab]')];
    const search = async (q: string) => {
        const input = root.querySelector<HTMLInputElement>('.top input')!;
        input.value = q;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    return { transport, store, el, root, picks, cells, tabs, search };
}

describe('the picker', () => {
    it('opens on the first group with no recents, its tab picked, and a tab shows its group', async () => {
        const p = await picker();
        expect(p.tabs()).toHaveLength(9);
        expect(p.tabs()[0]!.getAttribute('aria-selected')).toBe('true');
        expect(p.cells()[0]!.textContent!.trim()).toBe('\u{1F600}');
        expect(p.cells()[0]!.getAttribute('aria-label')).toBe('grinning face');
        p.tabs().find((b) => b.dataset.group === 'flags')!.click();
        await p.el.updateComplete;
        expect(p.cells()[0]!.textContent!.trim()).toBe('\u{1F3C1}');
        expect(p.root.querySelector('h3')!.textContent).toBe('Flags');
    });

    it('opens on the clock when something was picked before', async () => {
        const p = await picker((el) => el.store.settings.set(EMOJI_RECENTS, JSON.stringify(['\u{1F525}', '\u{1F389}'])));
        expect(p.tabs()).toHaveLength(10);
        expect(p.tabs()[0]!.getAttribute('aria-selected')).toBe('true');
        expect(p.cells().map((c) => c.textContent!.trim())).toEqual(['\u{1F525}', '\u{1F389}']);
        expect(p.root.querySelector('h3')!.textContent).toBe('Recently used');
    });

    it('marks ours, and a pick says which', async () => {
        const p = await picker((el) => (el.mine = ['\u{1F603}']));
        const ours = p.cells().filter((c) => c.classList.contains('mine'));
        expect(ours.map((c) => c.textContent!.trim())).toEqual(['\u{1F603}']);
        expect(ours[0]!.getAttribute('aria-pressed')).toBe('true');
        ours[0]!.click();
        expect(p.picks).toEqual(['\u{1F603}']);
    });

    it('searches in the reader’s language, Enter picking the first match', async () => {
        await setLanguage('ru');
        const p = await picker();
        await p.search('сердце');
        await until(() => p.cells().some((c) => c.textContent!.trim() === '❤️'));
        expect(p.root.querySelector('h3')!.textContent).toBe('Результаты поиска');
        expect(p.tabs().every((b) => b.getAttribute('aria-selected') === 'false')).toBe(true);
        p.root.querySelector<HTMLInputElement>('.top input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(p.picks).toHaveLength(1);
        expect(p.picks[0]).toBe(p.cells()[0]!.dataset.emoji);
        await p.search('qqqzzz');
        expect(p.root.querySelector('.empty')!.textContent).toBe('Таких эмодзи нет.');
    });

    it('takes a skin tone, keeps it, and draws the people in it', async () => {
        const p = await picker();
        const toggle = p.root.querySelector<HTMLButtonElement>('.tone-toggle')!;
        toggle.click();
        await p.el.updateComplete;
        const tones = [...p.root.querySelectorAll<HTMLButtonElement>('.tones [role=radio]')];
        expect(tones).toHaveLength(6);
        expect(tones[0]!.getAttribute('aria-checked')).toBe('true');
        tones[2]!.click();
        await p.el.updateComplete;
        expect(p.store.settings.get(EMOJI_TONE)).toBe('2');
        expect(p.transport.calls('setting', 'set').at(-1)?.[0]).toMatchObject({ key: EMOJI_TONE, value: '2' });
        expect(p.root.querySelector('.tones')).toBeNull();
        expect(toggle.textContent!.trim()).toBe('✋\u{1F3FC}');
        p.tabs().find((b) => b.dataset.group === 'people')!.click();
        await p.el.updateComplete;
        expect(p.cells()[0]!.textContent!.trim()).toBe('\u{1F44B}\u{1F3FC}');
        // A toned one goes by its base's name.
        expect(p.cells()[0]!.getAttribute('aria-label')).toBe('waving hand');
        // One that takes no tone stays as it is.
        p.tabs().find((b) => b.dataset.group === 'smileys')!.click();
        await p.el.updateComplete;
        expect(p.cells()[0]!.textContent!.trim()).toBe('\u{1F600}');
    });

    it('walks the grid with the keys, one cell in the tab order', async () => {
        const p = await picker();
        const input = p.root.querySelector<HTMLInputElement>('.top input')!;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(p.root.activeElement).toBe(p.cells()[0]);
        const key = (k: string) => (p.root.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        key('ArrowRight');
        expect(p.root.activeElement).toBe(p.cells()[1]);
        expect(p.cells().filter((c) => c.tabIndex === 0)).toEqual([p.cells()[1]]);
        key('ArrowLeft');
        expect(p.root.activeElement).toBe(p.cells()[0]);
        key('End');
        expect(p.root.activeElement).toBe(p.cells().at(-1));
        key('Home');
        expect(p.root.activeElement).toBe(p.cells()[0]);
        key('ArrowUp');
        expect(p.root.activeElement).toBe(input);
    });

    it('starts once its store comes, when it was drawn before its module loaded', async () => {
        // The sheet draws <aim-emoji-picker> before the chunk defining it is
        // in: on the upgrade Lit keeps .store aside until the first update.
        const { store } = await rigged();
        const el = document.createElement('aim-emoji-picker') as AimEmojiPicker;
        document.body.appendChild(el);
        el.store = store;
        await until(() => !!el.shadowRoot?.querySelector('.grid button'));
        expect(el.shadowRoot!.querySelectorAll('.tabs [role=tab]')).toHaveLength(9);
    });

    it("shows a room's own list alone, with no groups or tone", async () => {
        const p = await picker((el) => (el.allowed = ['\u{1F44D}', '❤', '\u{1F389}']));
        expect(p.tabs()).toHaveLength(0);
        expect(p.root.querySelector('.tone-toggle')).toBeNull();
        expect(p.cells().map((c) => c.textContent!.trim())).toEqual(['\u{1F44D}', '❤', '\u{1F389}']);
        expect(p.root.querySelector('h3')!.textContent).toBe('Reactions this room takes');
        await p.search('heart');
        expect(p.cells().map((c) => c.textContent!.trim())).toEqual(['❤️']);
        await p.search('cat');
        expect(p.cells()).toHaveLength(0);
    });
});

describe('the "+" after the quick six', () => {
    const m = { id: 'm1', timestamp: 1, reactions: { '\u{1F525}': { count: 1, mine: true } } } as unknown as Message;

    it('opens the picker, whose pick reacts as a quick one does and is remembered', async () => {
        const { transport, store } = await rigged();
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, items: [{ label: 'Reply', run: () => undefined }], quick: reactionBar(store, ACC, PAVEL, m) });
        await overlays.updateComplete;
        const quick = [...overlays.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick button')];
        expect(quick).toHaveLength(7);
        const more = quick.at(-1)!;
        expect(more.classList.contains('more')).toBe(true);
        expect(more.getAttribute('aria-label')).toBe('Add reaction');
        more.click();
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'reaction-picker', props: { mine: ['\u{1F525}'] } });
        const el = await sheetEl<AimEmojiPicker>(overlays, 'aim-emoji-picker');
        expect(el.mine).toEqual(['\u{1F525}']);
        await until(() => !!el.shadowRoot!.querySelector('.grid button'));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.grid button[data-emoji="\u{1F602}"]')!.click();
        await flush();
        expect(transport.calls('message', 'react').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, id: 'm1', emoji: '\u{1F602}' }]);
        expect(store.ui.state.sheets.some((s) => s.kind === 'reaction-picker')).toBe(false);
        expect(emojiRecents(store.settings)).toEqual(['\u{1F602}']);
    });

    it('takes ours back when picked again (the toggle is message react)', async () => {
        const { transport, store } = await rigged();
        reactionBar(store, ACC, PAVEL, m).pick('\u{1F525}');
        await flush();
        expect(transport.calls('message', 'react').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, id: 'm1', emoji: '\u{1F525}' }]);
    });
});
