import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    dialogMeta,
    dialogMode,
    readEnv,
    registerDialogMeta,
    slotVisible,
    slotsTaken,
    type DialogEnv,
    type DialogMeta,
    type DialogMode,
    type Platform,
} from '../src/state/dialogs.js';

/*
 * The 0.7 policy against the placement the app had before there was one
 * (state/details.ts `open`/`togglePeople`, app-shell.ts `#consoleDocks`
 * and `#measureRoom`), cell by cell, so that 0.8's switch shows exactly
 * which cells it moves. `today` below restates those rules as they were
 * written there, independently of dialogs.ts.
 */

const DETAILS: DialogMeta = { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide', follow: 'open-chat' };
const PEOPLE: DialogMeta = { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide' };
const CONSOLE: DialogMeta = { surfaces: ['modal', 'attached', 'window'], slot: 'console', columnMin: 320, noRoom: 'modal' };

const META: Record<string, DialogMeta> = {
    'contact-info': DETAILS,
    'muc-details': DETAILS,
    'muc-people': PEOPLE,
    'xml-console': CONSOLE,
};
const MODAL_KINDS = ['contacts', 'disco', 'preferences', 'forward', 'media-viewer', 'server-info', 'account', 'stickers', 'call'];

const ACC = 'ann@another.im';
const CHAT = 'reed@example.net';
const ctx = { activeAccount: ACC, openChat: CHAT };

/** Whose page is asked for: the open chat's own, or not. */
const SUBJECTS: Array<[string, Record<string, unknown>, boolean]> = [
    ['own', { acc: ACC, jid: CHAT }, true],
    ['another person', { acc: ACC, jid: 'kim@example.net' }, false],
    ['another account', { acc: 'bob@another.im', jid: CHAT }, false],
    ['an occupant (room+nick)', { acc: ACC, jid: CHAT, room: 'den@muc.example.net', nick: 'kim' }, false],
    ['an occupant (nick)', { acc: ACC, jid: CHAT, nick: 'kim' }, false],
    ['no props', {}, false],
];

const PLATFORMS: Platform[] = ['android', 'desktop', 'browser'];
const ROOMS = [Infinity, 2000, 1000, 720, 700, 661, 660, 659, 341, 340, 339, 321, 320, 319, 100, 0, -60];
/** The docked console's dragged width, or none attached. */
const CONSOLES: Array<number | null> = [null, 320, 380, 700];

/** The console's share of the room as app-shell's `#measureRoom` took it: only docked, its width within the room. */
function todayTaken(platform: Platform, phone: boolean, room: number, consoleWidth: number | null): number {
    if (consoleWidth === null) return 0;
    const docks = platform !== 'android' && !phone && room >= 320;
    return docks ? Math.max(320, Math.min(consoleWidth, room)) : 0;
}

/** Today's placement, as the code that placed it read. */
function today(kind: string, own: boolean, platform: Platform, phone: boolean, pane: string, room: number, consoleWidth: number | null): DialogMode {
    if (kind === 'xml-console') {
        // consoleFullScreen(): the Android app or a phone; #consoleDocks(): room >= CONSOLE_MIN_WIDTH.
        return platform !== 'android' && !phone && room >= 320 ? 'attached' : 'modal';
    }
    // Details' #room: room - taken - column >= 0; #wide(): #room && !#phone(). Android is not asked.
    const wide = room - todayTaken(platform, phone, room, consoleWidth) - 340 >= 0 && !phone;
    // Someone else's page, a room member's included, was always `ui.open`.
    if (!own) return 'modal';
    if (kind === 'muc-people') return wide ? 'attached' : 'modal';
    if (kind === 'contact-info' || kind === 'muc-details') return pane === 'sidebar' && wide ? 'attached' : 'modal';
    return 'modal';
}

function env(platform: Platform, phone: boolean, pane: 'modal' | 'sidebar', room: number, consoleWidth: number | null): DialogEnv {
    return {
        platform,
        width: phone ? 360 : 1100,
        phone,
        room,
        taken: todayTaken(platform, phone, room, consoleWidth),
        settings: { detailsPane: pane, dialogMode: 'auto' },
    };
}

describe('dialogMode: the 0.7 policy is today\'s placement', () => {
    it('matches every cell of kind × platform × phone × details_pane × room × console × subject', () => {
        let cells = 0;
        const misses: string[] = [];
        for (const kind of [...Object.keys(META), ...MODAL_KINDS]) {
            const meta = META[kind] ?? { surfaces: ['modal'] };
            for (const platform of PLATFORMS)
                for (const phone of [false, true])
                    for (const pane of ['modal', 'sidebar'] as const)
                        for (const room of ROOMS)
                            for (const cw of CONSOLES)
                                for (const [who, props, own] of SUBJECTS) {
                                    cells++;
                                    const want = today(kind, own, platform, phone, pane, room, cw);
                                    const got = dialogMode(kind, meta, props, env(platform, phone, pane, room, cw), ctx);
                                    if (got !== want) misses.push(`${kind} ${platform} phone=${phone} pane=${pane} room=${room} console=${cw} ${who}: ${got} ≠ ${want}`);
                                }
        }
        expect(misses).toEqual([]);
        expect(cells).toBeGreaterThan(20000);
    });

    // The rules spelled out, so a reader of a failure need not run the table in their head.
    it('puts the open chat\'s page beside it only with details_pane at sidebar and room', () => {
        const e = env('desktop', false, 'sidebar', 400, null);
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT }, e, ctx)).toBe('attached');
        expect(dialogMode('muc-details', DETAILS, { acc: ACC, jid: CHAT }, e, ctx)).toBe('attached');
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT }, env('desktop', false, 'modal', 400, null), ctx)).toBe('modal');
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT }, env('desktop', false, 'sidebar', 339, null), ctx)).toBe('modal');
    });

    it('opens anyone else\'s page as a sheet even with the sidebar on', () => {
        const e = env('desktop', false, 'sidebar', Infinity, null);
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: 'kim@example.net' }, e, ctx)).toBe('modal');
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT, room: 'den@muc.example.net', nick: 'kim' }, e, ctx)).toBe('modal');
    });

    it('puts a room\'s people beside the chat whatever details_pane says, not at phone width', () => {
        const props = { acc: ACC, jid: CHAT };
        expect(dialogMode('muc-people', PEOPLE, props, env('desktop', false, 'modal', 400, null), ctx)).toBe('attached');
        expect(dialogMode('muc-people', PEOPLE, props, env('desktop', true, 'sidebar', Infinity, null), ctx)).toBe('modal');
    });

    it('asks the details column only the width, not the Android app (a today-ism kept)', () => {
        const e = env('android', false, 'sidebar', 800, null);
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT }, e, ctx)).toBe('attached');
        expect(dialogMode('xml-console', CONSOLE, {}, e, ctx)).toBe('modal');
    });

    it('docks the console off Android and the phone, with room for its narrowest', () => {
        expect(dialogMode('xml-console', CONSOLE, { acc: ACC }, env('desktop', false, 'modal', 320, null), ctx)).toBe('attached');
        expect(dialogMode('xml-console', CONSOLE, { acc: ACC }, env('browser', false, 'modal', 319, null), ctx)).toBe('modal');
        expect(dialogMode('xml-console', CONSOLE, { acc: ACC }, env('desktop', true, 'modal', Infinity, null), ctx)).toBe('modal');
    });

    it('steps the details column aside for the docked console first', () => {
        const props = { acc: ACC, jid: CHAT };
        expect(dialogMode('muc-people', PEOPLE, props, env('desktop', false, 'modal', 720, 380), ctx)).toBe('attached');
        expect(dialogMode('muc-people', PEOPLE, props, env('desktop', false, 'modal', 719, 380), ctx)).toBe('modal');
    });

    it('never picks a window', () => {
        for (const room of ROOMS) expect(dialogMode('xml-console', CONSOLE, {}, env('desktop', false, 'sidebar', room, null), ctx)).not.toBe('window');
    });
});

describe('dialog metas', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('defaults an unregistered kind to modal only', () => {
        expect(dialogMeta('no-such-kind-registered').surfaces).toEqual(['modal']);
    });

    it('keeps modal among the surfaces of every kind', () => {
        registerDialogMeta('policy-test-attached-only', { surfaces: ['attached'], slot: 'details' });
        expect(dialogMeta('policy-test-attached-only').surfaces).toEqual(['modal', 'attached']);
        registerDialogMeta('policy-test-sized', { surfaces: ['modal'], width: '560px', height: '80%' });
        expect(dialogMeta('policy-test-sized')).toEqual({ surfaces: ['modal'], width: '560px', height: '80%' });
    });

    it('reads the environment: browser by default, desktop under Tauri, android in the app; details_pane from the settings', () => {
        const settings = { get: (k: string, d = '') => (k === 'details_pane' ? 'sidebar' : d) };
        const e = readEnv({ settings });
        expect(e.platform).toBe('browser');
        expect(e.room).toBe(Infinity);
        expect(e.taken).toBe(0);
        expect(e.settings).toEqual({ detailsPane: 'sidebar', dialogMode: 'auto' });
        expect(readEnv(null).settings.detailsPane).toBe('modal');
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        expect(readEnv(null).platform).toBe('desktop');
        vi.stubGlobal('AndroidShell', { pushStatus: () => '' });
        expect(readEnv(null).platform).toBe('android');
    });

    it('reads the phone breakpoint through matchMedia', () => {
        vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(max-width: 720px)' }) });
        expect(readEnv(null).phone).toBe(true);
    });
});

describe('slotVisible: the shell\'s room arithmetic', () => {
    const metaOf = (kind: string) => META[kind] ?? dialogMeta(kind);
    const people = { kind: 'muc-people', slot: 'details' as const };
    const consoleCol = (columnWidth = 380) => ({ kind: 'xml-console', slot: 'console' as const, columnWidth });

    it('shows nothing that is not attached', () => {
        expect(slotVisible([], Infinity, metaOf)).toEqual({ details: false, console: false });
    });

    it('shows the details column with its 340 of room', () => {
        expect(slotVisible([people], 340, metaOf).details).toBe(true);
        expect(slotVisible([people], 339, metaOf).details).toBe(false);
    });

    it('docks the console with its narrowest of room, and the details column gets what is left', () => {
        expect(slotVisible([consoleCol()], 320, metaOf).console).toBe(true);
        expect(slotVisible([consoleCol()], 319, metaOf).console).toBe(false);
        // 380 + 340 = 720.
        expect(slotVisible([people, consoleCol()], 720, metaOf)).toEqual({ details: true, console: true });
        expect(slotVisible([people, consoleCol()], 719, metaOf)).toEqual({ details: false, console: true });
        // The console within the room: 700 dragged, 500 of room → takes 500, none left.
        expect(slotsTaken([consoleCol(700)], 500, metaOf)).toBe(500);
        // Docked with 340 of room, the console takes all of it: the details column waits.
        expect(slotVisible([people, consoleCol()], 340, metaOf)).toEqual({ details: false, console: true });
    });

    it('drops the console over the window in the Android app and at phone width', () => {
        expect(slotVisible([people, consoleCol()], 2000, metaOf, { platform: 'android', phone: false })).toEqual({ details: true, console: false });
        expect(slotVisible([consoleCol()], 2000, metaOf, { platform: 'desktop', phone: true }).console).toBe(false);
        expect(slotsTaken([consoleCol()], 2000, metaOf, { platform: 'android', phone: false })).toBe(0);
    });

    it('agrees with today for every room and console width', () => {
        for (const room of ROOMS)
            for (const cw of CONSOLES) {
                const cols = cw === null ? [people] : [people, consoleCol(cw)];
                const want = room - todayTaken('desktop', false, room, cw) - 340 >= 0;
                expect(slotVisible(cols, room, metaOf, { platform: 'desktop', phone: false }).details, `room=${room} console=${cw}`).toBe(want);
            }
    });
});
