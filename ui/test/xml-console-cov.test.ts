import { afterEach, describe, expect, it } from 'vitest';
import { XmlConsole, type ConsoleSource } from '../src/state/xml-console.js';
import { CONSOLE_DEFAULT_WIDTH, CONSOLE_MIN_WIDTH, XmlConsoleDock } from '../src/state/xml-console-dock.js';
import { begunStore } from './state-cov-helpers.js';

/*
 * The XML console when the backend will not turn it on, its auto-scroll
 * switch, and the docked column in a page whose storage throws.
 */

const ACC = 'ann@another.im';

let restore: (() => void) | null = null;
afterEach(() => {
    restore?.();
    restore = null;
});

/** localStorage as a blocked page has it: every touch throws. */
function blockStorage() {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
            throw new Error('SecurityError: storage is blocked');
        },
    });
    restore = () => {
        if (had) Object.defineProperty(globalThis, 'localStorage', had);
        else delete (globalThis as { localStorage?: unknown }).localStorage;
    };
}

describe('the XML console', () => {
    it('says why the backend would not turn it on, and is off', async () => {
        const source: ConsoleSource = {
            onXmlConsole: () => () => undefined,
            accountXmlConsole: async () => {
                throw new Error('account is not connected');
            },
        };
        const c = new XmlConsole(source, ACC);
        let changes = 0;
        c.subscribe(() => changes++);
        await c.open();
        expect([c.enabled, c.error]).toEqual([false, 'account is not connected']);
        expect(changes).toBeGreaterThan(0);
    });

    it('turns auto-scroll off and on, telling whoever draws it', () => {
        const c = new XmlConsole({ onXmlConsole: () => () => undefined, accountXmlConsole: async () => ({ enabled: true }) }, ACC);
        let changes = 0;
        c.subscribe(() => changes++);
        c.setAutoScroll(false);
        expect(c.autoScroll).toBe(false);
        c.setAutoScroll(true);
        expect(c.autoScroll).toBe(true);
        expect(changes).toBe(2);
    });
});

describe('the docked console in a page whose storage is blocked', () => {
    it('starts at the default width, and a drag lasts as long as the page', async () => {
        const { store } = await begunStore('plaintext');
        blockStorage();
        const dock = new XmlConsoleDock(store);
        expect(dock.width).toBe(CONSOLE_DEFAULT_WIDTH);
        let changes = 0;
        dock.subscribe(() => changes++);
        dock.setWidth(100);
        expect(dock.width).toBe(CONSOLE_MIN_WIDTH);
        expect(changes).toBe(1);
    });
});
