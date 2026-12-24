// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { html } from 'lit';
import '../src/views/drawer.js';
import '../src/views/sheet.js';
import { registerSheet } from '../src/views/sheets/registry.js';
import { installWindowClose, putAway, type CloseWord } from '../src/state/window-close.js';
import { layerCount } from '../src/views/modal-layer.js';
import { overlaysFor, rig, tick, until } from './views2-cov-helpers.js';

/*
 * The system's close of the window (Alt+F4) with something open over the
 * page (state/window-close.ts): the top one goes, as Esc has it, and the
 * shell knows without asking when nothing is open.
 */

registerSheet('close-test', (props) => html`<aim-sheet heading=${String(props.name)}><p>${String(props.name)}</p></aim-sheet>`);

afterEach(() => {
    document.body.innerHTML = '';
});

describe("the system's close of the window", () => {
    it('puts away the menu, the dialog and each sheet in turn, then is the window\'s', async () => {
        const { store } = await rig();
        await overlaysFor(store);
        const said: CloseWord[] = [];
        let ask = () => {};
        const stop = installWindowClose(store, { say: (w) => void said.push(w), onAsked: (fn) => (ask = fn) });
        expect(said).toEqual(['clear']);
        const altF4 = async () => {
            const layers = layerCount();
            ask();
            if (said.at(-1) === 'put-away' || said.at(-1) === 'clear') await until(() => layerCount() < layers);
            await tick();
        };

        store.ui.open('close-test', { name: 'Settings' });
        await until(() => layerCount() === 1);
        store.ui.open('close-test', { name: 'A sheet over it' });
        await until(() => layerCount() === 2);
        void store.ui.confirm({ title: 'Sure?', text: '' });
        await until(() => layerCount() === 3);
        expect(said).toEqual(['clear', 'open']);

        await altF4();
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.sheets).toHaveLength(2);
        await altF4();
        expect(store.ui.state.sheets.map((s) => s.props.name)).toEqual(['Settings']);
        await altF4();
        expect(store.ui.state.sheets).toEqual([]);
        await until(() => said.at(-1) === 'clear');
        expect(said.filter((w) => w === 'put-away')).toHaveLength(3);
        // Nothing left: the shell closes the window without asking; asked all the same, it hears so.
        expect(putAway(store)).toBe(false);
        ask();
        expect(said.at(-1)).toBe('nothing');
        stop();
    });

    it('leaves a sheet Esc leaves up, so the window can still be closed', async () => {
        const { store } = await rig();
        document.body.insertAdjacentHTML('beforeend', '<aim-sheet sticky heading="Emoji"></aim-sheet>');
        await until(() => layerCount() === 1);
        expect(putAway(store)).toBe(false);
    });
});
