// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { REACTION_EXTRAS, REACTION_EXTRAS_MAX, reactionExtras, rememberReaction } from '../src/state/emoji-recents.js';
import { QUICK_REACTIONS, reactionBar } from '../src/views/chat-actions.js';
import '../src/views/emoji-picker.js';
import '../src/views/overlays.js';
import type { AimEmojiPicker } from '../src/views/emoji-picker.js';
import type { Message } from '../src/protocol/model.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, sheetEl, until } from './views2-cov-helpers.js';

/*
 * The reaction bar's extras: up to five emoji picked from the full picker,
 * shown after the quick six, the newest last, the oldest dropping out; a
 * quick one never among them, and a room's own list keeping out the rest.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const FIRE = '\u{1F525}';
const PARTY = '\u{1F389}';
const EXTRA = ['\u{1F525}', '\u{1F389}', '\u{1F914}', '\u{1F440}', '\u{1F680}', '\u{1F60E}'];

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function memSettings(init: Record<string, string> = {}) {
    const m = new Map(Object.entries(init));
    return { get: (k: string, d = '') => m.get(k) || d, set: (k: string, v: string) => void m.set(k, v), m };
}

async function rigged(extras?: string[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
    vi.spyOn(store.settings, 'load').mockResolvedValue();
    if (extras) store.settings.set(REACTION_EXTRAS, JSON.stringify(extras));
    return { transport, store };
}

const m = { id: 'm1', timestamp: 1, reactions: {} } as unknown as Message;

describe('rememberReaction', () => {
    it('adds at the newest end, moves a repeat there, and keeps five', () => {
        const s = memSettings();
        for (const e of EXTRA.slice(0, 5)) rememberReaction(s, e, QUICK_REACTIONS);
        expect(reactionExtras(s)).toEqual(EXTRA.slice(0, 5));
        rememberReaction(s, FIRE, QUICK_REACTIONS);
        expect(reactionExtras(s)).toEqual([...EXTRA.slice(1, 5), FIRE]);
        rememberReaction(s, EXTRA[5]!, QUICK_REACTIONS);
        expect(reactionExtras(s)).toHaveLength(REACTION_EXTRAS_MAX);
        expect(reactionExtras(s)).toEqual([...EXTRA.slice(2, 5), FIRE, EXTRA[5]]);
    });

    it('never takes a quick one, with or without its variation selector', () => {
        const s = memSettings();
        rememberReaction(s, '\u{1F44D}', QUICK_REACTIONS);
        rememberReaction(s, '❤', QUICK_REACTIONS);
        expect(s.m.has(REACTION_EXTRAS)).toBe(false);
        expect(reactionExtras(s)).toEqual([]);
    });

    it('reads a broken or foreign value as none', () => {
        expect(reactionExtras(memSettings({ [REACTION_EXTRAS]: '{' }))).toEqual([]);
        expect(reactionExtras(memSettings({ [REACTION_EXTRAS]: '{"a":1}' }))).toEqual([]);
        expect(reactionExtras(memSettings({ [REACTION_EXTRAS]: JSON.stringify([1, '', FIRE]) }))).toEqual([FIRE]);
    });
});

describe('the reaction bar with extras', () => {
    it('shows the extras after the quick six in the scrolling strip, then the "+" outside it', async () => {
        const { store } = await rigged([FIRE, PARTY]);
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, items: [{ label: 'Reply', run: () => undefined }], quick: reactionBar(store, ACC, PAVEL, m) });
        await overlays.updateComplete;
        const quick = [...overlays.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick button')];
        expect(quick.map((b) => b.textContent!.trim())).toEqual([...QUICK_REACTIONS, FIRE, PARTY, '']);
        expect(quick.at(-1)!.classList.contains('more')).toBe(true);
        // More than five in the strip, which scrolls; the "+" pinned outside it.
        const strip = overlays.shadowRoot!.querySelector<HTMLElement>('.quick-emoji')!;
        expect(strip.querySelectorAll('button')).toHaveLength(QUICK_REACTIONS.length + 2);
        expect(strip.contains(quick.at(-1)!)).toBe(false);
        expect(quick.at(-1)!.parentElement!.classList.contains('quick')).toBe(true);
        // The menu no longer widens for the extras: the strip's window is five emoji.
        expect(overlays.shadowRoot!.querySelector('.menu')!.classList.contains('wide')).toBe(false);
    });

    it('keeps the plain six in the strip and the "+" after it', async () => {
        const { store } = await rigged();
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, items: [], quick: reactionBar(store, ACC, PAVEL, m) });
        await overlays.updateComplete;
        expect(overlays.shadowRoot!.querySelectorAll('.quick button')).toHaveLength(7);
        expect(overlays.shadowRoot!.querySelectorAll('.quick-emoji button')).toHaveLength(6);
    });

    it('leaves out an extra the room does not take, and hands the picker its list', async () => {
        const { store } = await rigged([FIRE, PARTY]);
        const bar = reactionBar(store, ACC, PAVEL, m, ['\u{1F44D}', PARTY]);
        expect(bar.emoji).toEqual([...QUICK_REACTIONS, PARTY]);
        bar.more!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'reaction-picker', props: { allowed: ['\u{1F44D}', PARTY] } });
    });

    it('joins a pick from the picker to the extras and reacts with it', async () => {
        const THINK = '\u{1F914}';
        const before = EXTRA.filter((e) => e !== THINK);
        const { transport, store } = await rigged(before);
        const overlays = await overlaysFor(store);
        reactionBar(store, ACC, PAVEL, m).more!();
        const el = await sheetEl<AimEmojiPicker>(overlays, 'aim-emoji-picker');
        await until(() => !!el.shadowRoot!.querySelector('.grid button'));
        el.shadowRoot!.querySelector<HTMLButtonElement>(`.grid button[data-emoji="${THINK}"]`)!.click();
        await flush();
        expect(transport.calls('message', 'react').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, id: 'm1', emoji: THINK }]);
        // The sixth extra in: the oldest is gone.
        expect(reactionExtras(store.settings)).toEqual([...before.slice(1), THINK]);
        expect(reactionBar(store, ACC, PAVEL, m).emoji).toEqual([...QUICK_REACTIONS, ...before.slice(1), THINK]);
    });

    it('keeps a quick one picked there, and one taken back, out of the extras', async () => {
        const { store } = await rigged();
        const mineFire = { ...m, reactions: { [FIRE]: { reactors: [ACC], mine: true } } } as unknown as Message;
        reactionBar(store, ACC, PAVEL, mineFire).more!();
        const props = store.ui.state.sheets.at(-1)!.props as { pick: (e: string) => void };
        props.pick(FIRE);
        props.pick('\u{1F44D}');
        await flush();
        expect(reactionExtras(store.settings)).toEqual([]);
        props.pick(PARTY);
        await flush();
        expect(reactionExtras(store.settings)).toEqual([PARTY]);
    });
});
