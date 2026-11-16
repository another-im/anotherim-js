// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Settings } from '../src/state/settings.js';
import { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { contribute, menuItems } from '../src/views/menus.js';
import { dispatchShortcut, shortcut } from '../src/views/shortcuts.js';
import { registerSheet } from '../src/views/sheets/registry.js';
import { html } from 'lit';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';

describe('Ui', () => {
    it('stacks sheets and closes the top one, or one by id', () => {
        const ui = new Ui();
        ui.open('a');
        ui.open('b', { x: 1 });
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['a', 'b']);
        ui.close();
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['a']);
        ui.open('c');
        ui.close(ui.state.sheets[0]!.id);
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['c']);
    });

    it('raises a sheet already open with the same props instead of opening it twice', () => {
        const ui = new Ui();
        ui.open('details', { jid: 'a' });
        ui.open('other');
        const id = ui.state.sheets[0]!.id;
        ui.open('details', { jid: 'a' });
        expect(ui.state.sheets.map((s) => s.kind)).toEqual(['other', 'details']);
        expect(ui.state.sheets[1]!.id).toBe(id);
        ui.open('details', { jid: 'b' });
        expect(ui.state.sheets).toHaveLength(3);
    });

    it('answers a confirm, and cancels one a second dialog replaces', async () => {
        const ui = new Ui();
        const first = ui.confirm({ title: 'One?' });
        const second = ui.prompt({ title: 'Two', label: 'Name', value: 'x' });
        await expect(first).resolves.toBe(false);
        const d = ui.state.dialog;
        expect(d?.type).toBe('prompt');
        if (d?.type === 'prompt') d.resolve('typed');
        await expect(second).resolves.toBe('typed');
        expect(ui.state.dialog).toBeNull();
    });

    it('opens no menu for an empty list, and drops falsy items', () => {
        const ui = new Ui();
        ui.menu({ x: 0, y: 0, items: [false, null] });
        expect(ui.state.menu).toBeNull();
        ui.menu({ x: 0, y: 0, items: [false, { label: 'A', run: () => {} }] });
        expect(ui.state.menu?.items.map((i) => i.label)).toEqual(['A']);
    });

    it('lets a toast go by itself', () => {
        vi.useFakeTimers();
        const ui = new Ui();
        ui.toast('Copied', 1000);
        expect(ui.state.toast).toBe('Copied');
        vi.advanceTimersByTime(1001);
        expect(ui.state.toast).toBe('');
        vi.useRealTimers();
    });
});

describe('Settings', () => {
    it('reads through once, falls back to the default for "", and hears <Changed>', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const seen: string[] = [];
        settings.subscribe((k, v) => seen.push(`${k}=${v}`));
        const a = settings.read('chat_avatars');
        const b = settings.read('chat_avatars');
        expect(transport.calls('setting', 'get')).toHaveLength(1);
        transport.answer('setting', 'get', '');
        await Promise.all([a, b]);
        expect(settings.get('chat_avatars', '1')).toBe('1');
        expect(settings.has('chat_avatars')).toBe(true);
        transport.event('setting', 'Changed', { key: 'chat_avatars', value: '0' });
        expect(settings.get('chat_avatars', '1')).toBe('0');
        expect(seen).toEqual(['chat_avatars=', 'chat_avatars=0']);
    });

    it("leaves an account's own <Changed> (setting set -acc) out of the installation's values", async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const seen: string[] = [];
        settings.subscribe((k, v) => seen.push(`${k}=${v}`));
        transport.event('setting', 'Changed', { acc: 'ann@another.im', key: 'retract_hint', value: '0' });
        expect(settings.has('retract_hint')).toBe(false);
        expect(seen).toEqual([]);
        transport.event('setting', 'Changed', { key: 'retract_hint', value: '0' });
        expect(settings.get('retract_hint', '1')).toBe('0');
    });

    it('loads a view\'s keys as one get_many, each answer under its own key, joining a read already out', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const lone = settings.read('chat_avatars');
        const all = settings.load(['chat_avatars', 'enter_mode', 'status_dots', 'enter_mode']);
        expect(transport.calls('setting', 'get').map(([a]) => a.key)).toEqual(['chat_avatars']);
        expect(transport.calls('setting', 'get_many').map(([a]) => a.keys)).toEqual([['enter_mode', 'status_dots']]);
        // A read asked meanwhile joins the batch.
        void settings.read('status_dots');
        expect(transport.calls('setting', 'get')).toHaveLength(1);
        transport.answerSettings((k) => ({ chat_avatars: '0', enter_mode: '2' })[k] ?? '');
        await all;
        expect(await lone).toBe('0');
        expect([settings.get('chat_avatars'), settings.get('enter_mode'), settings.get('status_dots', 'x')]).toEqual(['0', '2', 'x']);
        expect(settings.has('status_dots')).toBe(true);
    });

    it('a set wins over a batched read that went out before it, key by key', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const seen: string[] = [];
        settings.subscribe((k, v) => seen.push(`${k}=${v}`));
        const loaded = settings.load(['store_plain', 'enter_mode']);
        settings.set('store_plain', '1');
        // A read asked after the write does not join the batch sent before it.
        const after = settings.read('store_plain');
        expect(transport.calls('setting', 'get').map(([a]) => a.key)).toEqual(['store_plain']);
        // Older than the write: store_plain keeps what was written, enter_mode takes its answer.
        const [[, many]] = transport.calls('setting', 'get_many');
        transport.deliver(['result', many!, { store_plain: '', enter_mode: '2' }]);
        await loaded;
        expect(settings.get('store_plain')).toBe('1');
        expect(settings.get('enter_mode')).toBe('2');
        transport.answer('setting', 'get', '1');
        expect(await after).toBe('1');
        expect(seen).toEqual(['store_plain=1', 'enter_mode=2']);
    });

    it('a key a batch leaves out is not cached, and a failed batch fails its keys', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        await Promise.all([
            settings.load(['store_plain', 'enter_mode']),
            (async () => {
                const [[, token]] = transport.calls('setting', 'get_many');
                transport.deliver(['result', token!, { store_plain: '1' }]);
            })(),
        ]);
        expect(settings.get('store_plain')).toBe('1');
        expect(settings.has('enter_mode')).toBe(false);
        const again = settings.load(['enter_mode', 'chat_avatars']);
        // The backend refuses the batch and each key alone (asked key by key after the refusal).
        transport.fail('setting', 'get_many', 'locked');
        await flush();
        for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['error', token!, 'locked']);
        await again;
        expect(settings.has('enter_mode') || settings.has('chat_avatars')).toBe(false);
    });

    it('asks key by key when the backend does not know get_many', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        const got = api.settingGetMany(['store_plain', 'enter_mode']);
        transport.fail('setting', 'get_many', 'unknown method get_many');
        await flush();
        const gets = transport.calls('setting', 'get');
        expect(gets.map(([a]) => a.key)).toEqual(['store_plain', 'enter_mode']);
        transport.deliver(['result', gets[0]![1]!, '1']);
        transport.deliver(['error', gets[1]![1]!, 'locked']);
        expect(await got).toEqual({ store_plain: '1' });
    });

    it('writes as a notify and applies it at once', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        settings.set('log_level', 'info');
        expect(transport.calls('setting', 'set')[0]).toEqual([{ key: 'log_level', value: 'info' }, undefined]);
        expect(settings.get('log_level')).toBe('info');
    });

    it('a set wins over a read that went out before it', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const seen: string[] = [];
        settings.subscribe((k, v) => seen.push(`${k}=${v}`));
        const before = settings.read('store_plain');
        settings.set('store_plain', '1');
        // The read went out first, so it answers what was there before.
        transport.answer('setting', 'get', '');
        expect(await before).toBe('1');
        expect(settings.get('store_plain')).toBe('1');
        expect(seen).toEqual(['store_plain=1']);
    });

    it('a read asked after a set does not join the one sent before it', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const before = settings.read('store_plain');
        settings.set('store_plain', '1');
        const after = settings.read('store_plain');
        const gets = transport.calls('setting', 'get');
        expect(gets).toHaveLength(2);
        transport.deliver(['result', gets[0][1]!, '']);
        transport.deliver(['result', gets[1][1]!, '1']);
        expect([await before, await after]).toEqual(['1', '1']);
        // Once both are in, a read joins nothing and asks again.
        void settings.read('store_plain');
        expect(transport.calls('setting', 'get')).toHaveLength(3);
    });

    it('a <Changed> wins over a read that went out before it', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        const before = settings.read('chat_avatars');
        transport.event('setting', 'Changed', { key: 'chat_avatars', value: '0' });
        transport.answer('setting', 'get', '1');
        expect(await before).toBe('0');
        expect(settings.get('chat_avatars')).toBe('0');
    });

    it('a read that went out after the last write is applied', async () => {
        const { transport, backend } = await fakeBackend();
        const settings = new Settings(backend, new TackyApi(backend));
        settings.set('chat_avatars', '0');
        const after = settings.read('chat_avatars');
        transport.answer('setting', 'get', '1');
        expect(await after).toBe('1');
        expect(settings.get('chat_avatars')).toBe('1');
    });
});

describe('menus', () => {
    it('collects contributions in order and skips what a contributor declines', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        let first = true;
        contribute('settings', 20, () => [{ label: 'Second', run: () => {} }]);
        contribute('settings', 10, () => [first && { label: 'First', run: () => {} }]);
        contribute('settings', 30, () => {
            throw new Error('a broken contributor must not take the menu with it');
        });
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        // The feature modules contribute to this menu too (Install app, at
        // 900), so only the head of it is this test's.
        const ours = () =>
            menuItems('settings', {}, store)
                .map((i) => i.label)
                .filter((l) => l === 'First' || l === 'Second');
        expect(menuItems('settings', {}, store).map((i) => i.label).slice(0, 2)).toEqual(['First', 'Second']);
        first = false;
        expect(ours()).toEqual(['Second']);
        spy.mockRestore();
    });
});

describe('shortcuts', () => {
    it('matches Ctrl or Cmd, and lets a declining handler pass the key on', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const hits: string[] = [];
        shortcut('Ctrl+Shift+K', () => {
            hits.push('first');
            return false;
        });
        shortcut('Ctrl+Shift+K', () => void hits.push('second'));
        const e = new KeyboardEvent('keydown', { key: 'K', ctrlKey: true, shiftKey: true, cancelable: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        expect(hits).toEqual(['first', 'second']);
        expect(e.defaultPrevented).toBe(true);
        const mac = new KeyboardEvent('keydown', { key: 'k', metaKey: true, shiftKey: true });
        expect(dispatchShortcut(mac, store)).toBe(true);
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: 'k' }), store)).toBe(false);
    });
});

describe('<aim-overlays>', () => {
    async function mounted() {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-overlays') as AimOverlays;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        return { store, el };
    }

    it('draws a registered sheet and pops it on its close event', async () => {
        registerSheet('test-sheet', (props, { close }) => html`<aim-sheet heading=${String(props.title)}>
                <p class="content">hello</p>
                <button slot="actions" class="done" @click=${close}>Done</button>
            </aim-sheet>`);
        const { store, el } = await mounted();
        store.ui.open('test-sheet', { title: 'Hi' });
        await el.updateComplete;
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        expect(sheet.getAttribute('heading')).toBe('Hi');
        await sheet.updateComplete;
        // The close button inside the frame fires `close`, which pops it.
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.x')!.click();
        await el.updateComplete;
        expect(store.ui.state.sheets).toHaveLength(0);
        el.remove();
    });

    it('keeps a sheet open for a click on its own content', async () => {
        registerSheet('test-content', () => html`<aim-sheet heading="Content">
                <button class="inside">Press</button>
            </aim-sheet>`);
        const { store, el } = await mounted();
        store.ui.open('test-content');
        await el.updateComplete;
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        sheet.querySelector<HTMLButtonElement>('.inside')!.click();
        expect(store.ui.state.sheets).toHaveLength(1);
        // The scrim is the host itself.
        sheet.click();
        expect(store.ui.state.sheets).toHaveLength(0);
        el.remove();
    });

    it('keeps a sheet open for a press in it let go over the scrim, as a text selection dragged out (#115)', async () => {
        registerSheet('test-drag', () => html`<aim-sheet heading="Drag">
                <p class="words">Some text to select</p>
            </aim-sheet>`);
        const { store, el } = await mounted();
        store.ui.open('test-drag');
        await el.updateComplete;
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        const press = (on: Element) => on.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
        // Pressed on slotted words, and on the card's header in its shadow root: the click lands on the host either way.
        press(sheet.querySelector('.words')!);
        sheet.click();
        expect(store.ui.state.sheets).toHaveLength(1);
        press(sheet.shadowRoot!.querySelector('header')!);
        sheet.click();
        expect(store.ui.state.sheets).toHaveLength(1);
        // Pressed and let go on the scrim: closes.
        press(sheet);
        sheet.click();
        expect(store.ui.state.sheets).toHaveLength(0);
        el.remove();
    });

    it('keeps a dialog open for a press in it let go over its scrim (#115)', async () => {
        const { store, el } = await mounted();
        const answer = store.ui.confirm({ title: 'Sure?', text: 'Some words to select' });
        await el.updateComplete;
        const scrim = el.shadowRoot!.querySelector<HTMLElement>('.dialog-scrim')!;
        const press = (on: Element) => on.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
        press(el.shadowRoot!.querySelector('.dialog p')!);
        scrim.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.dialog-scrim')).not.toBeNull();
        press(scrim);
        scrim.click();
        await expect(answer).resolves.toBe(false);
        await flush();
        el.remove();
    });

    it('runs a menu item and closes the menu', async () => {
        const { store, el } = await mounted();
        const run = vi.fn();
        store.ui.menu({ x: 10, y: 10, title: 'Pavel', items: [{ label: 'Copy address', run }] });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.menu-title')?.textContent).toContain('Pavel');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.menu button.item')!.click();
        expect(run).toHaveBeenCalledOnce();
        expect(store.ui.state.menu).toBeNull();
        el.remove();
    });

    it('answers a prompt with what was typed, and a scrim click as cancel', async () => {
        const { store, el } = await mounted();
        const answer = store.ui.prompt({ title: 'Rename', label: 'Name', value: 'Old' });
        await el.updateComplete;
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('.dialog input')!;
        expect(input.value).toBe('Old');
        input.value = 'New';
        el.shadowRoot!.querySelector<HTMLFormElement>('.dialog')!.requestSubmit();
        await expect(answer).resolves.toBe('New');

        const again = store.ui.confirm({ title: 'Sure?' });
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLElement>('.dialog-scrim')!.click();
        await expect(again).resolves.toBe(false);
        await flush();
        el.remove();
    });
});

describe('Store.onConnected', () => {
    it('runs the hooks when an account reaches connected', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const seen: string[] = [];
        store.onConnected((acc) => seen.push(acc));
        const begun = store.begin();
        transport.answer('storage', 'status', 'ready');
        await flush();
        transport.event('conn', 'State', { acc: 'a@x', state: 'connecting' });
        transport.event('conn', 'State', { acc: 'a@x', state: 'connected' });
        expect(seen).toEqual(['a@x']);
        void begun;
    });

    it('makes a feature controller once', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const make = vi.fn(() => ({ n: 1 }));
        expect(store.feature('x', make)).toBe(store.feature('x', make));
        expect(make).toHaveBeenCalledOnce();
    });
});
