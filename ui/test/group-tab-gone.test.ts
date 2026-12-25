// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import '../src/views/group-bar.js';

/*
 * The chat list's tabs follow the roster itself (issue #253): it is read
 * again after its rows were drawn, and nothing else asks for a draw then.
 */

const ACC = 'ann@another.im';
const WAIT = { timeout: 3000 };

afterEach(() => document.body.replaceChildren());

describe("a contacts' group's tab", () => {
    it('goes with its last contact, and comes with its first, with no other change to draw', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin(ACC);
        await vi.waitFor(() => expect(store.state.roster.length).toBeGreaterThan(0), WAIT);
        const bar = document.createElement('aim-group-bar');
        bar.store = store;
        // The rows drawn before the roster was read again: none of them says the group.
        bar.rows = [];
        document.body.append(bar);
        await bar.updateComplete;
        const tabs = () => [...bar.shadowRoot!.querySelectorAll<HTMLElement>('.tab')].map((x) => x.dataset.tab);
        expect(tabs()).toContain('g:Duck pond');

        const view = chatlistView(store);
        view.select('g:Duck pond');
        let told = 0;
        view.subscribe(() => told++);
        const members = store.state.roster.filter((r) => r.groups.includes('Duck pond'));
        expect(members.length).toBeGreaterThan(0);
        for (const r of members) store.api.wire.roster.item({ acc: ACC, jid: r.jid, groups: [] });
        await vi.waitFor(() => expect(store.state.roster.some((r) => r.groups.includes('Duck pond'))).toBe(false), WAIT);
        await bar.updateComplete;
        expect(tabs()).toEqual(['all', 'groups']);
        // The list under the tab that went hears of it too, and All is in front.
        expect(told).toBeGreaterThan(0);
        expect(view.active([])).toBe('all');

        store.api.wire.roster.item({ acc: ACC, jid: members[0]!.jid, groups: ['Herons'] });
        await vi.waitFor(() => expect(store.state.roster.some((r) => r.groups.includes('Herons'))).toBe(true), WAIT);
        await bar.updateComplete;
        expect(tabs()).toContain('g:Herons');
        await backend.stop();
    });
});
