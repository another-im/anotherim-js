import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    columnAllowed,
    dialogMeta,
    dialogMode,
    dialogModeSetting,
    readEnv,
    registerDialogMeta,
    slotVisible,
    slotsTaken,
    type DialogEnv,
    type DialogMeta,
    type DialogMode,
    type DialogModeSetting,
    type Platform,
} from '../src/state/dialogs.js';

/*
 * The 0.8 policy (design §3b; the user, 2026-11-02: unified dialogs in
 * 0.8.0-beta1) cell by cell: every kind class (modal-only, the details
 * column's own pages, a room's people, the console, a companion such as
 * contacts) × platform × phone × width × dialog_mode × room × console ×
 * subject. `spec` below restates §3b with the user's rulings of
 * 2026-11-02, independently of dialogs.ts: phone width modal always; the
 * Android app always Auto, by the same widths, its tablets docking the
 * console too; Popups modal; Beside the chat attached with room; Auto
 * attached with room, 0.7's columns (details, people, console) at any
 * width past a phone's and the 0.8 companions from 1100 px; the details
 * pages only for the open conversation's own; never a window.
 */

const DETAILS: DialogMeta = { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide', follow: 'open-chat', autoAnyWidth: true };
const PEOPLE: DialogMeta = { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide', follow: 'open-chat', autoAnyWidth: true };
const CONSOLE: DialogMeta = { surfaces: ['modal', 'attached', 'window'], slot: 'console', columnMin: 320, noRoom: 'modal', autoAnyWidth: true };
const COMPANION: DialogMeta = { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 380, noRoom: 'modal' };

const META: Record<string, DialogMeta> = {
    'contact-info': DETAILS,
    'muc-details': DETAILS,
    'muc-people': PEOPLE,
    'xml-console': CONSOLE,
    'contacts (companion)': COMPANION,
};
const MODAL_KINDS = ['forward', 'add-contact', 'join-room', 'invite', 'verify-keys', 'profile-edit', 'preferences', 'media-viewer', 'stickers', 'call'];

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
const SETTINGS: DialogModeSetting[] = ['auto', 'modal', 'attached'];
const WIDTHS = [360, 720, 900, 1099, 1100, 1280, 2560];
const ROOMS = [Infinity, 2000, 1000, 720, 700, 661, 660, 659, 381, 380, 379, 341, 340, 339, 321, 320, 319, 100, 0, -60];
/** The docked console's dragged width, or none attached. */
const CONSOLES: Array<number | null> = [null, 320, 380, 700];

/** The console's share of the room: only docked, its width within the room. */
function specTaken(e: Omit<DialogEnv, 'taken'>, consoleWidth: number | null): number {
    if (consoleWidth === null) return 0;
    return specAllowed(e, 'xml-console') && e.room >= 320 ? Math.max(320, Math.min(consoleWidth, e.room)) : 0;
}

/** §3b's gate before the room: the platform, the window, the setting, the kind's age. */
function specAllowed(e: Pick<DialogEnv, 'platform' | 'phone' | 'width' | 'settings'>, kind = 'contacts (companion)'): boolean {
    if (e.phone) return false;
    const android = e.platform === 'android';
    const setting = android ? 'auto' : e.settings.dialogMode;
    if (setting === 'modal') return false;
    if (setting === 'attached') return true;
    const of07 = kind === 'contact-info' || kind === 'muc-details' || kind === 'muc-people' || kind === 'xml-console';
    return of07 || e.width >= 1100;
}

/** §3b as written. */
function spec(kind: string, own: boolean, e: DialogEnv): DialogMode {
    const meta = META[kind];
    if (!meta) return 'modal';
    if (meta.follow && !own) return 'modal';
    if (!specAllowed(e, kind)) return 'modal';
    if (kind === 'xml-console') return e.room >= 320 ? 'attached' : 'modal';
    return e.room - (e.taken ?? 0) >= (meta.columnWidth ?? 340) ? 'attached' : 'modal';
}

function env(platform: Platform, width: number, setting: DialogModeSetting, room: number, consoleWidth: number | null): DialogEnv {
    const base = { platform, width, phone: width <= 720, room, settings: { dialogMode: setting } };
    return { ...base, taken: specTaken(base, consoleWidth) };
}

describe('dialogMode: the 0.8 policy is design §3b', () => {
    it('matches every cell of kind × platform × width × dialog_mode × room × console × subject', () => {
        let cells = 0;
        const misses: string[] = [];
        for (const kind of [...Object.keys(META), ...MODAL_KINDS]) {
            const meta = META[kind] ?? { surfaces: ['modal'] };
            for (const platform of PLATFORMS)
                for (const width of WIDTHS)
                    for (const setting of SETTINGS)
                        for (const room of ROOMS)
                            for (const cw of CONSOLES)
                                for (const [who, props, own] of SUBJECTS) {
                                    cells++;
                                    const e = env(platform, width, setting, room, cw);
                                    const want = spec(kind, own, e);
                                    const got = dialogMode(kind, meta, props, e, ctx);
                                    if (got !== want) misses.push(`${kind} ${platform} w=${width} ${setting} room=${room} console=${cw} ${who}: ${got} ≠ ${want}`);
                                }
        }
        expect(misses).toEqual([]);
        expect(cells).toBeGreaterThan(100000);
    });

    // The rules spelled out, so a reader of a failure need not run the table in their head.
    const own = { acc: ACC, jid: CHAT };

    it("Auto: 0.7's columns beside the chat wherever they fit, the 0.8 companions from 1100 px", () => {
        for (const [kind, meta] of [['contact-info', DETAILS], ['muc-people', PEOPLE]] as const) {
            expect(dialogMode(kind, meta, own, env('desktop', 1100, 'auto', 400, null), ctx), kind).toBe('attached');
            expect(dialogMode(kind, meta, own, env('desktop', 900, 'auto', 400, null), ctx), kind).toBe('attached');
            expect(dialogMode(kind, meta, own, env('desktop', 900, 'auto', 339, null), ctx), kind).toBe('modal');
        }
        expect(dialogMode('contacts', COMPANION, own, env('desktop', 1100, 'auto', 400, null), ctx)).toBe('attached');
        expect(dialogMode('contacts', COMPANION, own, env('desktop', 1099, 'auto', 400, null), ctx)).toBe('modal');
        expect(dialogMode('xml-console', CONSOLE, own, env('browser', 1280, 'auto', 320, null), ctx)).toBe('attached');
        expect(dialogMode('xml-console', CONSOLE, own, env('browser', 900, 'auto', 320, null), ctx)).toBe('attached');
    });

    it('the Android app: always Auto, by the same widths, a tablet keeping the columns and docking the console', () => {
        for (const setting of SETTINGS) {
            expect(dialogMode('muc-people', PEOPLE, own, env('android', 900, setting, 400, null), ctx), setting).toBe('attached');
            expect(dialogMode('contact-info', DETAILS, own, env('android', 900, setting, 400, null), ctx), setting).toBe('attached');
            expect(dialogMode('contacts', COMPANION, own, env('android', 900, setting, 400, null), ctx), setting).toBe('modal');
            expect(dialogMode('contacts', COMPANION, own, env('android', 1280, setting, 400, null), ctx), setting).toBe('attached');
            expect(dialogMode('xml-console', CONSOLE, own, env('android', 1280, setting, Infinity, null), ctx), setting).toBe('attached');
            expect(dialogMode('xml-console', CONSOLE, own, env('android', 900, setting, 320, null), ctx), setting).toBe('attached');
            expect(dialogMode('xml-console', CONSOLE, own, env('android', 900, setting, 319, null), ctx), setting).toBe('modal');
            expect(dialogMode('xml-console', CONSOLE, own, env('android', 600, setting, Infinity, null), ctx), setting).toBe('modal');
            expect(dialogMode('muc-people', PEOPLE, own, env('android', 600, setting, Infinity, null), ctx), setting).toBe('modal');
        }
    });

    it('Auto: a companion without room for its own column is a popup', () => {
        expect(dialogMode('contacts', COMPANION, {}, env('desktop', 1280, 'auto', 380, null), ctx)).toBe('attached');
        expect(dialogMode('contacts', COMPANION, {}, env('desktop', 1280, 'auto', 379, null), ctx)).toBe('modal');
    });

    it('Popups: every kind over the window, at any width', () => {
        for (const [kind, meta] of Object.entries(META)) expect(dialogMode(kind, meta, own, env('desktop', 2560, 'modal', Infinity, null), ctx), kind).toBe('modal');
    });

    it('Beside the chat: every companion beside the chat wherever it fits, also under 1100 px', () => {
        for (const [kind, meta] of Object.entries(META)) expect(dialogMode(kind, meta, own, env('desktop', 900, 'attached', 400, null), ctx), kind).toBe('attached');
        expect(dialogMode('contacts', COMPANION, {}, env('desktop', 900, 'attached', 200, null), ctx)).toBe('modal');
    });

    it('a phone: modal always, whatever the setting', () => {
        for (const setting of SETTINGS)
            for (const [kind, meta] of Object.entries(META)) {
                expect(dialogMode(kind, meta, own, env('browser', 360, setting, Infinity, null), ctx), `${kind} phone ${setting}`).toBe('modal');
                expect(dialogMode(kind, meta, own, env('android', 360, setting, Infinity, null), ctx), `${kind} android phone ${setting}`).toBe('modal');
            }
    });

    it('transactional kinds (no attached surface) are modal always', () => {
        for (const kind of MODAL_KINDS) expect(dialogMode(kind, { surfaces: ['modal'] }, own, env('desktop', 2560, 'attached', Infinity, null), ctx), kind).toBe('modal');
    });

    it('opens anyone else\'s page as a sheet, beside the chat or not', () => {
        const e = env('desktop', 1280, 'attached', Infinity, null);
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: 'kim@example.net' }, e, ctx)).toBe('modal');
        expect(dialogMode('contact-info', DETAILS, { acc: ACC, jid: CHAT, room: 'den@muc.example.net', nick: 'kim' }, e, ctx)).toBe('modal');
        // A companion has no subject: its props are its own.
        expect(dialogMode('contacts', COMPANION, { acc: 'bob@another.im' }, e, ctx)).toBe('attached');
    });

    it('steps the right column aside for the docked console first', () => {
        expect(dialogMode('muc-people', PEOPLE, own, env('desktop', 1280, 'auto', 720, 380), ctx)).toBe('attached');
        expect(dialogMode('muc-people', PEOPLE, own, env('desktop', 1280, 'auto', 719, 380), ctx)).toBe('modal');
    });

    it('never picks a window', () => {
        for (const room of ROOMS) expect(dialogMode('xml-console', CONSOLE, {}, env('desktop', 1280, 'attached', room, null), ctx)).not.toBe('window');
    });

    it('reads the stored setting, Auto for anything it does not know', () => {
        expect(dialogModeSetting('modal')).toBe('modal');
        expect(dialogModeSetting('attached')).toBe('attached');
        expect(dialogModeSetting('auto')).toBe('auto');
        expect(dialogModeSetting('')).toBe('auto');
        expect(dialogModeSetting('sidebar')).toBe('auto');
        expect(dialogModeSetting(undefined)).toBe('auto');
    });

    it('columnAllowed: an env with no width or settings reads as wide and Auto', () => {
        expect(columnAllowed({})).toBe(true);
        expect(columnAllowed({ platform: 'android' })).toBe(true);
        expect(columnAllowed({ platform: 'android' }, CONSOLE)).toBe(true);
        expect(columnAllowed({ platform: 'android', phone: true }, CONSOLE)).toBe(false);
        expect(columnAllowed({ platform: 'android', width: 900, settings: { dialogMode: 'modal' } }, PEOPLE)).toBe(true);
        expect(columnAllowed({ width: 900 }, PEOPLE)).toBe(true);
        expect(columnAllowed({ width: 900, settings: { dialogMode: 'modal' } }, PEOPLE)).toBe(false);
        expect(columnAllowed({ phone: true })).toBe(false);
        expect(columnAllowed({ width: 1099 })).toBe(false);
        expect(columnAllowed({ width: 1099, settings: { dialogMode: 'attached' } })).toBe(true);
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
    });

    it('gives a companion that names no column the right one, 340 wide, over the window without room', () => {
        registerDialogMeta('policy-test-companion', { surfaces: ['modal', 'attached'], width: '560px' });
        expect(dialogMeta('policy-test-companion')).toEqual({ surfaces: ['modal', 'attached'], width: '560px', slot: 'details', columnWidth: 340, noRoom: 'modal' });
        registerDialogMeta('policy-test-companion-wide', { surfaces: ['modal', 'attached'], columnWidth: 400, noRoom: 'hide' });
        expect(dialogMeta('policy-test-companion-wide')).toMatchObject({ slot: 'details', columnWidth: 400, noRoom: 'hide' });
        registerDialogMeta('policy-test-sized', { surfaces: ['modal'], width: '560px', height: '80%' });
        expect(dialogMeta('policy-test-sized')).toEqual({ surfaces: ['modal'], width: '560px', height: '80%' });
    });

    it('reads the environment: browser by default, desktop under Tauri, android in the app; dialog_mode from the settings', () => {
        const settings = { get: (k: string, d = '') => (k === 'dialog_mode' ? 'attached' : d) };
        const e = readEnv({ settings });
        expect(e.platform).toBe('browser');
        expect(e.room).toBe(Infinity);
        expect(e.taken).toBe(0);
        expect(e.settings).toEqual({ dialogMode: 'attached' });
        expect(readEnv(null).settings.dialogMode).toBe('auto');
        // 0.7's details_pane is no longer read.
        expect(readEnv({ settings: { get: (k: string, d = '') => (k === 'details_pane' ? 'modal' : d) } }).settings.dialogMode).toBe('auto');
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

    it('docks the console on an Android tablet as on a desktop, every column off at phone width', () => {
        expect(slotVisible([people, consoleCol()], 2000, metaOf, { platform: 'android', phone: false })).toEqual({ details: true, console: true });
        expect(slotVisible([people, consoleCol()], 2000, metaOf, { platform: 'android', phone: true })).toEqual({ details: false, console: false });
        expect(slotVisible([consoleCol()], 2000, metaOf, { platform: 'desktop', phone: true }).console).toBe(false);
        expect(slotsTaken([consoleCol()], 2000, metaOf, { platform: 'android', phone: false })).toBe(380);
        expect(slotsTaken([consoleCol()], 2000, metaOf, { platform: 'android', phone: true })).toBe(0);
    });

    it('agrees with the policy for every room, console width, window and setting', () => {
        for (const room of ROOMS)
            for (const cw of CONSOLES)
                for (const width of WIDTHS)
                    for (const setting of SETTINGS) {
                        const cols = cw === null ? [people] : [people, consoleCol(cw)];
                        const e = env('desktop', width, setting, room, cw);
                        const want = spec('muc-people', true, e) === 'attached';
                        expect(slotVisible(cols, room, metaOf, e).details, `room=${room} console=${cw} w=${width} ${setting}`).toBe(want);
                    }
    });

    it('moves the columns with the setting and the window: Popups takes them all off, a narrow Auto window the 0.8 ones', () => {
        const comp = { kind: 'contacts (companion)', slot: 'details' as const };
        const wide = { platform: 'desktop' as const, phone: false, width: 1280 };
        expect(slotVisible([comp, consoleCol()], 2000, metaOf, { ...wide, settings: { dialogMode: 'auto' } })).toEqual({ details: true, console: true });
        expect(slotVisible([comp, consoleCol()], 2000, metaOf, { ...wide, settings: { dialogMode: 'modal' } })).toEqual({ details: false, console: false });
        // Auto at 1000: the 0.8 companion is a popup, 0.7's console still docks.
        expect(slotVisible([comp, consoleCol()], 2000, metaOf, { ...wide, width: 1000, settings: { dialogMode: 'auto' } })).toEqual({ details: false, console: true });
        expect(slotVisible([people], 2000, metaOf, { ...wide, width: 1000, settings: { dialogMode: 'auto' } }).details).toBe(true);
        expect(slotVisible([comp, consoleCol()], 2000, metaOf, { ...wide, width: 1000, settings: { dialogMode: 'attached' } })).toEqual({ details: true, console: true });
        // The companion's own 380 out of what the console leaves.
        expect(slotVisible([comp, consoleCol()], 759, metaOf, { ...wide, settings: { dialogMode: 'auto' } })).toEqual({ details: false, console: true });
    });
});
