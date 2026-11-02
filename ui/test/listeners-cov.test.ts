import { afterEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Colors } from '../src/state/colors.js';
import { Observable } from '../src/state/observable.js';
import { fakeBackend } from './fake-transport.js';
import { autoAnswer, until } from './state-cov-helpers.js';

/*
 * A listener that throws is one listener's fault: the colours and every
 * Observable say so on the console and go on telling the others.
 */

afterEach(() => vi.restoreAllMocks());

describe('a listener that throws', () => {
    it('does not keep the colours from the rest', async () => {
        const { transport, backend } = await fakeBackend();
        autoAnswer(transport, { 'color.batch': { 'pavel@another.im': '#a0b0c0' } });
        const colors = new Colors(new TackyApi(backend));
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const heard: string[] = [];
        colors.subscribe(() => {
            throw new Error('a view gone');
        });
        colors.subscribe(() => heard.push(colors.jid('pavel@another.im')));
        expect(colors.jid('pavel@another.im')).toBe('');
        await until(() => heard.length > 0, 'the colour');
        expect(heard).toEqual(['#a0b0c0']);
        expect(error).toHaveBeenCalledWith('anotherim: colour listener threw', expect.any(Error));
    });

    it('does not keep an Observable’s change from the rest', () => {
        class Thing extends Observable {
            poke() {
                this.changed();
            }
        }
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const thing = new Thing();
        const heard: number[] = [];
        thing.subscribe(() => {
            throw new Error('boom');
        });
        thing.subscribe(() => heard.push(1));
        thing.poke();
        expect(heard).toEqual([1]);
        expect(error).toHaveBeenCalledWith('anotherim: a listener threw', expect.any(Error));
    });
});
