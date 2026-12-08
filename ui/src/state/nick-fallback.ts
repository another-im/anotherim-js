import { t } from '../i18n/index.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { chatActions } from './chat-actions.js';
import { isNickCharsRefusal, refusedNickChars, safeNick } from './nick-chars.js';
import type { Store } from './store.js';

const watching = new WeakSet<Store>();

/**
 * A room that refused the nick the profile gave (the account's default nick,
 * which libtacky writes into every new bookmark) for its characters is
 * joined again by itself under the nick without them, once a session, and
 * the user told: a nick nobody picked for the room is no reason to stay out.
 * A nick picked for the room is the user's to change (the room gate's
 * "Change my nickname…"). Installed once, from the main window (boot).
 */
export function watchNickFallback(store: Store): void {
    if (watching.has(store)) return;
    watching.add(store);
    const tried = new Set<string>();
    store.backend.on('bookmarks', 'RoomState', (args) => {
        if (String(args.state ?? '') !== 'error') return;
        const acc = String(args.acc ?? '');
        const room = roomOf(String(args.jid ?? '')).toLowerCase();
        const condition = String(args.error ?? '');
        const text = String(args.reason ?? '');
        if (!acc || !room || (condition !== 'jid-malformed' && !/Bad value of attribute 'to'/i.test(text))) return;
        const key = `${acc}\n${room}`;
        if (tried.has(key)) return;
        const row = store.state.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === room && chatAcc(c, store.state.activeAccount) === acc);
        void store.api.wire.bookmarks
            .default_nick<string>({ acc })
            .then((d) => {
                const fallback = String(d ?? '');
                const nick = row?.nick || fallback;
                if (!nick || nick !== fallback || tried.has(key)) return;
                const chars = refusedNickChars(nick);
                if (!chars.length || !isNickCharsRefusal(condition, text, nick)) return;
                tried.add(key);
                const safe = safeNick(nick, acc.split('@')[0] ?? '');
                chatActions(store).joinRoom(acc, room, safe);
                store.ui.toast(t("This server doesn't accept {chars} in a nickname: joining as {nick}.", { chars: chars.join(' '), nick: safe }), 6000);
            })
            .catch(() => undefined);
    });
}
