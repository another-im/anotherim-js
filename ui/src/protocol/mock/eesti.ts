import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { edition } from '../../edition.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';

/*
 * The Estonian edition's corner of the mock: the frames the profile screen
 * writes (`vcard get/setName/clearName`, `nick publish`; `avatar publish` is
 * the accounts mock's), and a stranger to meet the contacts-first gate. The
 * broker is not the backend, so it is not here: `make dev EDITION=eesti`
 * signs in through `mock/sso-broker.ts`, which the Vite server answers.
 */

interface OwnCard {
    fn: string;
    given: string;
    family: string;
    nickname: string;
}

function card(ctx: MockContext): OwnCard | undefined {
    return ctx.state.get(`vcard:${ctx.acc}`) as OwnCard | undefined;
}

/** The account's own vCard, `{fetched, fn, ...}` as vcard.tcl's `get` answers. */
mockHandler('vcard.get', (_args, ctx) => {
    const c = card(ctx);
    return { fetched: true, fn: c?.fn ?? '', given: c?.given ?? '', family: c?.family ?? '', nickname: c?.nickname ?? '' };
});

mockHandler('vcard.setName', (args, ctx) => {
    ctx.state.set(`vcard:${ctx.acc}`, {
        fn: String(args.fn ?? ''),
        given: String(args.given ?? ''),
        family: String(args.family ?? ''),
        nickname: String(args.nickname ?? ''),
    });
    return {};
});

mockHandler('vcard.clearName', (_args, ctx) => {
    ctx.state.delete(`vcard:${ctx.acc}`);
    return {};
});

/** The XEP-0172 nick, where `nick get` (the switch) reads it back. */
mockHandler('nick.publish', (args, ctx) => {
    ctx.state.set(`nick:${ctx.acc}`, String(args.nick ?? ''));
    ctx.later(() => ctx.emit('nick', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
    return null;
});

/**
 * Someone with history and no roster item: what a directory hit or an
 * invitation link leaves, and what the gate stands in front of. The roster
 * mock's `add` asks and, two seconds later, is granted.
 */
function addStranger(ctx: MockContext): ChatEntry {
    const jid = 'kadri.kask@another.im';
    const had = ctx.chats.find((c) => c.jid === jid);
    if (had) return had;
    const chat: ChatEntry = {
        jid,
        name: 'Kadri Kask',
        source: 'free',
        subscription: 'none',
        groupchat: false,
        autojoin: false,
        last_activity: nowUs() - 2 * 24 * 3600 * 1_000_000,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
    };
    ctx.chats.push(chat);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return chat;
}

/** For the smoke test and the console: `anotherim.backend.notify('mock', 'stranger', {})`. */
mockHandler('mock.stranger', (_args, ctx) => {
    addStranger(ctx);
    return null;
});

// In `make dev` of the edition the stranger is simply there; a built page
// (the smoke test's) asks for them, so the plain screens keep their three rows.
mockStartup((ctx) => {
    if (edition.eesti && import.meta.env.DEV) addStranger(ctx);
});
