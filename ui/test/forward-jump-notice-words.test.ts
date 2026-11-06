// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { revealIn } from '../src/views/chat-view.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * A click on our own forward's "Forwarded from" header, whose jump to the
 * original took the whole window up and left an empty strip under the
 * composer.
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';

afterEach(() => {
    document.body.replaceChildren();
});

describe('a jump to a row moves the feed and nothing round it', () => {
    it('puts back every box up the tree that the browser scrolled with the feed', () => {
        // The window's shell, a shadow root, the chat's column, the feed, its row.
        const shell = document.createElement('div');
        document.body.append(shell);
        const root = shell.attachShadow({ mode: 'open' });
        const column = document.createElement('div');
        const feed = document.createElement('div');
        const target = document.createElement('div');
        feed.append(target);
        column.append(feed);
        root.append(column);
        // What WebKit does for a row the feed cannot centre: the feed as far
        // as it goes, and the shell's hidden overflow for the rest.
        target.scrollIntoView = () => {
            feed.scrollTop = 663;
            column.scrollTop = 12;
            shell.scrollTop = 135;
        };
        revealIn(feed, target, 'center');
        expect(feed.scrollTop).toBe(663);
        expect(column.scrollTop).toBe(0);
        expect(shell.scrollTop).toBe(0);
    });

    it("never lets the window's shell stay scrolled, whoever scrolled it", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })] });
        const shell = new AimAppShell();
        shell.store = seeded.store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        shell.scrollTop = 135;
        shell.scrollLeft = 4;
        shell.dispatchEvent(new Event('scroll'));
        expect(shell.scrollTop).toBe(0);
        expect(shell.scrollLeft).toBe(0);
    });
});
