import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/**
 * A store begun over the fake transport on `lists`' accounts, the first in
 * front, each account answered its own chat list; what was sent while it
 * began is cleared. The same walk as multi-account-list.test.ts's `seeded`.
 */
export async function seededStore(lists: Record<string, ChatEntry[]>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', Object.keys(lists));
    await flush();
    answerLists(transport, lists);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, backend, store };
}

/** Answer every `chatlist get` in flight with its account's rows. */
export function answerLists(transport: FakeTransport, lists: Record<string, ChatEntry[]>) {
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        transport.deliver(['result', token!, (lists[String(args.acc)] ?? []) as never]);
    }
}

/** A chat row with every field a list needs, a messaged one by default. */
export function chatRow(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}
