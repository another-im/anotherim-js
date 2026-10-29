// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { AimChatList } from '../src/views/chat-list.js';
import '../src/views/features.js';
import { WAIT } from './timing.js';

/*
 * What linking a large Telegram account costs the UI (#53: "after linking a
 * Telegram account with about 1500 contacts ... the app lags"). The events
 * are the ones libtacky's own client emitted in tackygram's bench
 * (tests/e2e/bench-link.tcl, 2026-10-29: 1500 chats with the roster
 * privilege): per contact five roster <Changed> and five chatlist <Item>
 * (the gateway's push, the approval, the subscribe back, the gateway's
 * answer, a name), two presence <Changed>, and the contact's subscribe,
 * which libtacky approved itself (-preauth 1), then its subscribed. None
 * of these contacts has a message, so none is a listed row. The UI must
 * stay cheap per contact and ask the backend nothing per contact.
 */

const GW = 'telegram.load.example';
const CONTACTS = 1500;

const realSetTimeout = globalThis.setTimeout;
const turn = () => new Promise((r) => realSetTimeout(r, 0));

/** The mock, with a way in for events the test makes and a count of what the UI sends. */
class LoadTransport extends MockTransport {
    #onFrame: ((f: InboundFrame) => void) | null = null;
    sent = new Map<string, number>();
    override async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        return super.start(onFrame);
    }
    override send(frame: OutboundFrame): void {
        const k = `${frame[0]}.${frame[1]}`;
        this.sent.set(k, (this.sent.get(k) ?? 0) + 1);
        super.send(frame);
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
}

function row(jid: string, name: string): Record<string, JsonValue> {
    return {
        jid,
        name,
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
    };
}

describe('linking a gateway with 1500 contacts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    it('costs the UI little per contact and asks the backend nothing per contact', async () => {
        const transport = new LoadTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await vi.waitFor(() => expect(store.state.connState[ACCOUNT]).toBe('connected'), WAIT);
        for (let i = 0; i < 5; i++) {
            await turn();
            await shell.updateComplete;
        }
        const shellUpdates = vi.spyOn(AimAppShell.prototype as unknown as { updated: () => void }, 'updated');
        const listUpdates = vi.spyOn(AimChatList.prototype as unknown as { updated: () => void }, 'updated');
        transport.sent.clear();

        // As the gateway's line sends them since #53: a few contacts at a
        // time, the next ones once the earlier were answered.
        const BURST = 10;
        let busy = 0;
        const t0 = performance.now();
        for (let i = 0; i < CONTACTS; i += BURST) {
            const s = performance.now();
            for (let k = i; k < i + BURST; k++) {
                const jid = `${2000000 + k}@${GW}`;
                const name = `Chat ${String(k + 1).padStart(4, '0')}`;
                for (let p = 0; p < 5; p++) {
                    transport.event('roster', 'Changed', { acc: ACCOUNT, jid, action: 'set' });
                    transport.event('chatlist', 'Item', { acc: ACCOUNT, item: row(jid, name) });
                }
                transport.event('presence', 'Changed', { acc: ACCOUNT, jid, show: 'online' });
                transport.event('roster', 'Subscribe', { acc: ACCOUNT, jid, type: 'subscribe', nick: name, preauth: true });
                transport.event('roster', 'Subscribe', { acc: ACCOUNT, jid, type: 'subscribed' });
                transport.event('presence', 'Changed', { acc: ACCOUNT, jid, show: 'online' });
            }
            await turn();
            await shell.updateComplete;
            busy += performance.now() - s;
        }
        await vi.waitFor(() => expect(store.state.chats.filter((c) => c.jid.endsWith(`@${GW}`))).toHaveLength(CONTACTS), WAIT);
        const wall = performance.now() - t0;
        const perContact = busy / CONTACTS;
        const asked = [...transport.sent.entries()].filter(([k]) => !k.startsWith('avatar.'));
        // (The numbers for the issue's reply; vitest prints them with the run.)
        console.info(
            `gateway link load: ${CONTACTS} contacts, ${(busy / 1000).toFixed(2)} s busy (${perContact.toFixed(2)} ms a contact), ` +
                `${(wall / 1000).toFixed(2)} s wall; shell updates ${shellUpdates.mock.calls.length}, chat list updates ${listUpdates.mock.calls.length}; ` +
                `sent ${JSON.stringify(Object.fromEntries(transport.sent))}`,
        );
        // Nothing asked of the backend per contact: no approval or add of
        // ours beside libtacky's, no vCard per request, no request rows.
        const perContactAsks = asked.reduce((n, [, v]) => n + v, 0);
        expect(perContactAsks).toBeLessThan(CONTACTS / 10);
        expect(store.state.chats.filter((c) => c.jid.endsWith(`@${GW}`) && c.last_activity > 0)).toHaveLength(0);
        // The list and the shell redraw per burst at most, not per event.
        expect(shellUpdates.mock.calls.length).toBeLessThanOrEqual(CONTACTS / BURST + 10);
        // A generous bound for a loaded CI machine; the run prints the real one.
        expect(perContact).toBeLessThan(10);
    }, 120_000);
});
