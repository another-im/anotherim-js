import { afterEach, describe, expect, it, vi } from 'vitest';
import { Ui } from '../src/state/ui.js';
import { registerDialogMeta } from '../src/state/dialogs.js';

/*
 * The attached half of `Ui` (state/dialogs.ts): one column per slot, kept
 * across room changes, put away by slot or id, and `show` routing by the
 * policy while `open` stays a sheet whatever the kind can be.
 */

registerDialogMeta('ua-details', { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide', follow: 'open-chat' });
registerDialogMeta('ua-people', { surfaces: ['modal', 'attached'], slot: 'details', columnWidth: 340, noRoom: 'hide' });
registerDialogMeta('ua-console', { surfaces: ['modal', 'attached', 'window'], slot: 'console', columnMin: 320, noRoom: 'modal' });

describe('Ui attached columns', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('starts with none and an unmeasured room', () => {
        const ui = new Ui();
        expect(ui.state.attached).toEqual([]);
        expect(ui.room).toBe(Infinity);
        expect(ui.attached('details')).toBeUndefined();
        expect(ui.visible('details')).toBe(false);
    });

    it('attaches in the kind\'s slot, one per slot, details before console', () => {
        const ui = new Ui();
        const seen: number[] = [];
        ui.subscribe((s) => seen.push(s.attached.length));
        const c = ui.attach('ua-console', { acc: 'a' });
        const d = ui.attach('ua-details', { acc: 'a', jid: 'b' });
        expect(ui.state.attached.map((a) => a.slot)).toEqual(['details', 'console']);
        expect(c.slot).toBe('console');
        expect(d.slot).toBe('details');
        // Another kind in the same slot replaces the first.
        const p = ui.attach('ua-people', { acc: 'a', jid: 'b' });
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['ua-people', 'ua-console']);
        expect(p.id).not.toBe(d.id);
        expect(seen).toEqual([1, 2, 2]);
    });

    it('keeps the id for the same kind and props, a new one otherwise', () => {
        const ui = new Ui();
        const a = ui.attach('ua-details', { acc: 'a', jid: 'b' });
        let calls = 0;
        ui.subscribe(() => calls++);
        expect(ui.attach('ua-details', { acc: 'a', jid: 'b' }).id).toBe(a.id);
        expect(calls).toBe(0);
        expect(ui.attach('ua-details', { acc: 'a', jid: 'c' }).id).not.toBe(a.id);
    });

    it('takes an explicit slot, and refuses a kind that has none', () => {
        const ui = new Ui();
        expect(ui.attach('ua-people', {}, 'console').slot).toBe('console');
        expect(() => ui.attach('contacts', {})).toThrow(/no attached slot/);
    });

    it('detaches by slot and by id', () => {
        const ui = new Ui();
        const d = ui.attach('ua-details', {});
        ui.attach('ua-console', {});
        ui.detach('console');
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['ua-details']);
        ui.attach('ua-console', {});
        ui.detach(d.id);
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['ua-console']);
        let calls = 0;
        ui.subscribe(() => calls++);
        ui.detach('details');
        ui.detach(9999);
        expect(calls).toBe(0);
    });

    it('re-asks visibility on setRoom, keeping the columns', () => {
        const ui = new Ui();
        let calls = 0;
        ui.subscribe(() => calls++);
        ui.attach('ua-details', {});
        ui.attach('ua-console', {});
        ui.setColumnWidth('console', 380);
        ui.setRoom(720);
        expect(ui.room).toBe(720);
        expect([ui.visible('details'), ui.visible('console')]).toEqual([true, true]);
        expect(ui.taken()).toBe(380);
        ui.setRoom(500);
        expect([ui.visible('details'), ui.visible('console')]).toEqual([false, true]);
        ui.setRoom(319);
        // The console steps out (over the window), the details column has the room back.
        expect([ui.visible('details'), ui.visible('console')]).toEqual([false, false]);
        // Docked again, the console within the room takes all 340 of it.
        ui.setRoom(340);
        expect([ui.visible('details'), ui.visible('console')]).toEqual([false, true]);
        ui.detach('console');
        expect(ui.visible('details')).toBe(true);
        expect(ui.state.attached).toHaveLength(1);
        const before = calls;
        ui.setRoom(340);
        expect(calls).toBe(before);
    });

    it('docks the console in the Android app on a tablet, and hides it at phone width (the user, 2026-11-02)', () => {
        const ui = new Ui();
        ui.attach('ua-console', {});
        expect(ui.visible('console')).toBe(true);
        vi.stubGlobal('AndroidShell', { pushStatus: () => '' });
        expect(ui.visible('console')).toBe(true);
        vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(max-width: 720px)' }) });
        expect(ui.visible('console')).toBe(false);
    });

    it('routes show by the policy and says what it did', () => {
        const ui = new Ui();
        const asked: Array<[string, Record<string, unknown>]> = [];
        ui.usePolicy((kind, props) => {
            asked.push([kind, props]);
            return kind === 'ua-details' ? 'attached' : 'modal';
        });
        expect(ui.show('ua-details', { jid: 'b' })).toBe('attached');
        expect(ui.attached('details')?.props).toEqual({ jid: 'b' });
        expect(ui.state.sheets).toEqual([]);
        expect(ui.show('ua-console', { acc: 'a' })).toBe('modal');
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['ua-console']);
        expect(ui.attached('console')).toBeUndefined();
        expect(asked.map(([k]) => k)).toEqual(['ua-details', 'ua-console']);
        // A policy that says attached for a kind with no slot still opens a sheet.
        ui.usePolicy(() => 'attached');
        expect(ui.show('contacts', {})).toBe('modal');
        // Window is never the policy's to give; a sheet then.
        ui.usePolicy(() => 'window');
        expect(ui.show('ua-console', { acc: 'z' })).toBe('modal');
        ui.usePolicy(null);
    });

    it('asks dialogMode with the env provider by default', () => {
        const ui = new Ui();
        ui.useEnv(() => ({
            platform: 'desktop',
            width: 1100,
            phone: false,
            room: 500,
            taken: 0,
            settings: { dialogMode: 'auto' },
            openChat: 'b',
            activeAccount: 'a',
        }));
        expect(ui.show('ua-details', { acc: 'a', jid: 'b' })).toBe('attached');
        expect(ui.show('ua-details', { acc: 'a', jid: 'someone-else' })).toBe('modal');
        expect(ui.show('contacts', {})).toBe('modal');
        // Shown again while it is up: not opened twice.
        expect(ui.show('ua-details', { acc: 'a', jid: 'b' })).toBe('attached');
        expect(ui.state.attached.filter((a) => a.kind === 'ua-details')).toHaveLength(1);
        ui.detach('details');
        ui.useEnv(null);
        // Without the shell's word: Auto, no chat open, so a page is a sheet.
        expect(ui.show('ua-details', { acc: 'a', jid: 'b' })).toBe('modal');
        expect(ui.show('ua-console', { acc: 'a' })).toBe('attached');
    });

    it('steps back an attached column by its id: its own page first, then away; a sheet back as before', () => {
        const ui = new Ui();
        const col = ui.attach('ua-details', {});
        let deep = true;
        ui.onBack(col.id, () => {
            if (!deep) return false;
            deep = false;
            return true;
        });
        expect(ui.back(col.id)).toBe(true);
        expect(ui.attached('details')).toBeDefined();
        expect(ui.back(col.id)).toBe(true);
        expect(ui.attached('details')).toBeUndefined();
        // No id: the top sheet, never a column.
        ui.attach('ua-details', {});
        expect(ui.back()).toBe(false);
        ui.open('contacts');
        expect(ui.back()).toBe(true);
        expect(ui.state.sheets).toEqual([]);
        expect(ui.attached('details')).toBeDefined();
    });

    it('leaves the columns up on closeAll', () => {
        const ui = new Ui();
        ui.attach('ua-details', {});
        ui.open('contacts');
        ui.closeAll();
        expect(ui.state.sheets).toEqual([]);
        expect(ui.state.attached.map((a) => a.kind)).toEqual(['ua-details']);
    });

    it('keeps open a sheet for a kind that could be attached', () => {
        const ui = new Ui();
        ui.usePolicy(() => 'attached');
        ui.open('ua-details', { acc: 'a', jid: 'b' });
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['ua-details']);
        expect(ui.state.attached).toEqual([]);
        expect(ui.isModal('ua-details')).toBe(true);
        expect(ui.isModal('ua-details', { acc: 'a', jid: 'b' })).toBe(true);
        expect(ui.isModal('ua-details', { acc: 'a' })).toBe(false);
        ui.close();
        expect(ui.isModal('ua-details')).toBe(false);
    });
});
