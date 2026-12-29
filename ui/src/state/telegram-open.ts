import { t } from '../i18n/index.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { AdhocCommand, conditionOf, type AdhocState } from './adhoc.js';
import { openRoom, roomRow } from './bookmarks.js';
import { chatActions, inRoom } from './chat-actions.js';
import { drafts } from './drafts.js';
import { gateways, LINK_NODE, needsLink, networkName } from './gateways.js';
import { isGuestAccount } from './guest-link.js';
import { identifyAddress } from './identify.js';
import { askToOpen, platformOpener } from './links.js';
import { mux } from './mux.js';
import { errorCondition, rawReason, reason } from './reason.js';
import type { Store } from './store.js';
import { isTg, parseTelegramLink, telegramWebAddress, type TelegramLink } from './telegram-link.js';
import { telegramLinked } from './telegram-linked.js';

/*
 * A Telegram link opened in the app (issue #318), through the gateway an
 * account is linked to: the chat, at the message where the link names one.
 *
 * Telegram is asked what a link leads to only when it is followed, never
 * for one merely shown. Following one joins nothing, writes nothing and
 * starts nothing: a group the user is not in is the gateway's own `join`
 * command, its question shown and answered by the user; a bot's start
 * parameter goes in the empty field, to be sent or not.
 *
 * With no account linked a t.me address is the browser's as ever (`takes`).
 * A `tg:` one that the system hands over all the same (its entry there is
 * taken back a moment after the unlinking) says that Telegram is not linked,
 * with the way to link it and the browser for its https form.
 */

/** How long a link opened at a start waits for its account to connect. */
const CONNECT_MS = 20_000;

/** An account and its linked Telegram gateway's address. */
interface Way {
    acc: string;
    jid: string;
}

export class TelegramLinks {
    #store: Store;
    /** The link followed last: an older one still being asked about does nothing more. */
    #gen = 0;
    #open: (url: string) => Promise<boolean>;
    #connectMs: number;

    constructor(store: Store, open: (url: string) => Promise<boolean> = platformOpener(), connectMs = CONNECT_MS) {
        this.#store = store;
        this.#open = open;
        this.#connectMs = connectMs;
    }

    /** Whether a click on `url` is the app's: a Telegram link it can read, and an account linked to Telegram. */
    takes(url: string): boolean {
        return telegramLinked(this.#store).any() && !!parseTelegramLink(url);
    }

    /** The address "Open in browser" on a message's menu goes to; '' for a link the app does not take, or one with no https form. */
    browserAddress(url: string): string {
        const link = this.takes(url) ? parseTelegramLink(url) : null;
        return link ? (isTg(url) ? telegramWebAddress(link) : url) : '';
    }

    openInBrowser(url: string): void {
        void this.#open(url);
    }

    /**
     * Follow a link: `here` the account whose chat it was clicked in, '' for
     * one the system opened the app with, which is asked about first where
     * the app does not have its chat.
     */
    async follow(uri: string, here = ''): Promise<void> {
        const gen = ++this.#gen;
        const live = () => gen === this.#gen;
        const link = parseTelegramLink(uri);
        if (!link) return this.#store.ui.toast(t('This link opens only in Telegram.'), 5000);
        const web = isTg(uri) ? telegramWebAddress(link) : uri;
        const front = here || this.#store.state.activeAccount;
        await telegramLinked(this.#store).load();
        if (!live()) return;
        const ways = this.#ways(front);
        if (!ways.length) return this.#unlinked(web);
        const known = this.#known(ways, link);
        if (known) return this.#show(known.acc, known.chat.jid, link);
        // An invite has its own question, whether to join.
        if (!here && link.kind !== 'invite' && !(await askToOpen(this.#store, telegramUri(link), true))) return;
        if (!live()) return;
        const way = await this.#store.ui.toastWhile(t('Checking…'), this.#up(front, !here));
        if (!live()) return;
        if (this.#store.state.connState[way.acc] !== 'connected') return this.#refused(t('Telegram did not open it.'), web, t('Not connected.'));
        try {
            await this.#lookUp(way, ways, link, web, live);
        } catch (err) {
            if (live()) await (notFound(err) ? this.#refused(t('Telegram did not find it.'), web) : this.#refused(t('Telegram did not open it.'), web, reason(err)));
        }
    }

    /** The linked accounts, `front` first, then those that are up. */
    #ways(front: string): Way[] {
        const { activeAccount, connState } = this.#store.state;
        const at = front || activeAccount;
        const down = (acc: string) => (connState[acc] === 'connected' ? 0 : 1);
        return telegramLinked(this.#store)
            .list()
            .sort((a, b) => Number(b.acc === at) - Number(a.acc === at) || down(a.acc) - down(b.acc));
    }

    /** The first of the linked accounts that is up, with `wait` waited for where none is yet; the one in front as it is, when none comes. */
    async #up(front: string, wait: boolean): Promise<Way> {
        const first = () => this.#ways(front).find((w) => this.#store.state.connState[w.acc] === 'connected');
        if (!first() && wait) await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timer);
                off();
                resolve();
            };
            const timer = setTimeout(done, this.#connectMs);
            const off = this.#store.subscribe(() => first() && done());
        });
        return first() ?? this.#ways(front)[0]!;
    }

    /** The chat the app has for a link that names it by its id. */
    #known(ways: Way[], link: TelegramLink): { acc: string; chat: ChatEntry } | null {
        for (const { acc, jid } of ways) {
            const chat = link.kind === 'private' ? roomRow(this.#store, acc, groupJid(link.id, jid)) : link.kind === 'user' ? this.#row(acc, `${link.id}@${jid}`) : undefined;
            if (chat) return { acc, chat };
        }
        return null;
    }

    #row(acc: string, jid: string): ChatEntry | undefined {
        if (isGroup(jid)) return roomRow(this.#store, acc, jid);
        const { chats, activeAccount } = this.#store.state;
        return chats.find((c) => !c.groupchat && c.jid.toLowerCase() === jid.toLowerCase() && chatAcc(c, activeAccount) === acc);
    }

    async #lookUp({ acc, jid: gateway }: Way, ways: Way[], link: TelegramLink, web: string, live: () => boolean): Promise<void> {
        const { ui } = this.#store;
        if (link.kind === 'user') return this.#show(acc, `${link.id}@${gateway}`, link);
        if (link.kind === 'private') {
            // Its rooms are told to their members alone.
            const jid = groupJid(link.id, gateway);
            const id = await ui.toastWhile(t('Checking…'), identifyAddress(this.#store, acc, jid));
            if (!live()) return;
            if (!id.exists) return this.#refused(t('You are not in this Telegram chat.'), web);
            return this.#enter(acc, jid, link);
        }
        if (link.kind === 'invite') return this.#join(acc, gateway, `https://t.me/+${link.hash}`, link, web, live);
        const jid = await ui.toastWhile(t('Checking…'), gateways(this.#store).translate(acc, { jid: gateway }, `@${link.name}`));
        if (!live()) return;
        if (!jid) return this.#refused(t('Telegram did not find it.'), web);
        // The account that has the chat, where the one asked has not; a group's row stays after it was left, and is none.
        const has = ways.find((w) => within(this.#row(w.acc, jid)));
        if (has) return this.#show(has.acc, this.#row(has.acc, jid)!.jid, link);
        if (isGroup(jid)) {
            chatActions(this.#store).rememberUsername(jid, `@${link.name}`);
            return this.#join(acc, gateway, `https://t.me/${link.name}`, link, web, live);
        }
        return this.#show(acc, jid, link);
    }

    /** The gateway `jid` is at, where the account is linked to it; '' for any other address. */
    gatewayOf(acc: string, jid: string): string {
        const at = roomOf(jid).toLowerCase();
        const way = telegramLinked(this.#store).list().find((w) => w.acc === acc && at.endsWith(`@${w.jid.toLowerCase()}`));
        return way?.jid ?? '';
    }

    /**
     * Join on the row of a group the user may have left (issue #343). Only
     * the gateway's command lets one in again, and it takes a link or a
     * public name, never an address: the name a link followed here had,
     * asked anew whether it is still this group's. With none, `join` as any
     * room, and the room says why it refuses.
     */
    async rejoin(acc: string, jid: string, join: () => void): Promise<void> {
        const gen = ++this.#gen;
        const live = () => gen === this.#gen;
        const gateway = this.gatewayOf(acc, jid);
        const group = roomOf(jid).toLowerCase().replace(/^(-\d+)\.\d+@/, '$1@');
        const name = chatActions(this.#store).usernameOf(group);
        const web = `https://t.me/${name.slice(1)}`;
        const link = name ? parseTelegramLink(web) : null;
        if (!link || this.#store.state.connState[acc] !== 'connected') return join();
        const now = await this.#store.ui.toastWhile(t('Checking…'), gateways(this.#store).translate(acc, { jid: gateway }, name).catch(() => ''));
        if (!live()) return;
        if (now.toLowerCase() !== group) return join();
        try {
            await this.#join(acc, gateway, web, link, web, live);
        } catch (err) {
            if (live()) await this.#refused(t('Telegram did not open it.'), web, reason(err));
        }
    }

    /**
     * A group or channel the user is not in as far as the app knows, by the gateway's `join`
     * command (XEP-0050): it says what the link leads to, and joins on the
     * last step alone, which goes only on the user's yes. One the user is in
     * already is opened.
     */
    async #join(acc: string, gateway: string, address: string, link: TelegramLink, web: string, live: () => boolean): Promise<void> {
        const { ui, backend } = this.#store;
        const command = new AdhocCommand(backend, acc, gateway);
        const step = async (go: () => void): Promise<AdhocState> => {
            go();
            const s = await ui.toastWhile(t('Checking…'), answered(command));
            if (s.error) throw new Error(s.condition ? `${s.error} (${s.condition})` : s.error);
            return s;
        };
        try {
            let s = await step(() => command.start('join'));
            const field = s.form?.fields?.find((f) => f.type === 'text-single' && f.var)?.var;
            if (s.status === 'executing' && field) s = await step(() => command.act(s.actions.includes('next') ? 'next' : s.defaultAction, { [field]: [address] }));
            if (!live()) return;
            if (s.status === 'executing') {
                const words = [s.form?.instructions, ...s.notes.map((n) => n.body)].filter(Boolean).join('\n');
                if (!(await ui.confirm({ title: t('Join this Telegram chat?'), text: words, confirm: t('Join') })) || !live()) return;
                s = await step(() => command.act(s.actions.includes('complete') ? 'complete' : s.defaultAction));
            }
            const said = s.notes.map((n) => n.body).join('\n');
            if (s.notes.some((n) => n.type === 'error')) return await this.#refused(t('Telegram did not open it.'), web, said);
            const room = /\bxmpp:([^\s?]+)\?join\b/.exec(said)?.[1] ?? '';
            // Its own gateway's room, and no other address the words may hold.
            if (room && room.slice(room.indexOf('@') + 1).toLowerCase() === gateway.toLowerCase()) return await this.#enter(acc, room, link);
            // Asked to join: an admin answers.
            ui.toast(said || t('Done'), 6000);
        } finally {
            command.dispose();
        }
    }

    /** Into the room of a group the user is a member of, which the app has no chat of yet, or the row of one left. */
    async #enter(acc: string, jid: string, link: TelegramLink): Promise<void> {
        const chat = roomRow(this.#store, acc, jid);
        if (!chat) await openRoom(this.#store, acc, jid);
        else if (!within(chat)) chatActions(this.#store).joinRoom(acc, jid);
        await this.#show(acc, chat?.jid ?? `${jid}?join`, link);
    }

    /** The chat on screen, at the link's message; a start parameter in its empty field. */
    async #show(acc: string, chat: string, link: TelegramLink): Promise<void> {
        const store = this.#store;
        const topic = await this.#topic(acc, chat, link);
        const row = topic ? roomRow(store, acc, topic)?.jid : chat;
        // A topic with no chat here yet is opened as its row in the forum's page is.
        if (topic && !row) await mux(store).openChannel(acc, topic);
        else await store.openChat(row!, acc);
        const jid = topic && !row ? store.state.openChat : row!;
        if (link.kind === 'name' && link.start && !isGroup(jid)) {
            const d = drafts(store);
            if (!d.get(acc, jid).text.trim()) d.setText(acc, jid, `/start ${link.start}`);
        }
        // A room's archive ids are Telegram's own message numbers.
        if (!link.post || !isGroup(jid) || topicOf(jid) === link.post) return;
        if (store.state.openChat !== jid || store.state.activeAccount !== acc) return;
        if (!(await store.history.gotoId(link.post)) && store.state.openChat === jid) store.ui.toast(t('The message was not found.'), 4000);
    }

    /** The room of the forum's topic the link names, by itself or as the message that began it: one the app has, or the forum lists. */
    async #topic(acc: string, chat: string, link: TelegramLink): Promise<string | undefined> {
        if (!isGroup(chat) || topicOf(chat)) return undefined;
        const room = chat.replace(/\?.*$/, '');
        const m = mux(this.#store);
        if (link.topic && !m.order(acc, room) && (await m.knownRoom(acc, room))) await m.refreshChannels(acc, room);
        for (const n of [link.topic, link.post]) {
            const jid = n && room.replace('@', `.${n}@`);
            if (jid && (roomRow(this.#store, acc, jid) || m.channel(acc, room, jid))) return jid;
        }
        return undefined;
    }

    /** Not opened here: why, in the gateway's words too where it has any, and the browser where the link has a form for it. */
    async #refused(why: string, web: string, words = ''): Promise<void> {
        const { ui } = this.#store;
        if (!web) return ui.toast([why, words].filter(Boolean).join(' '), 5000);
        const go = t('This opens {url} on {host} in your browser.', { url: web, host: new URL(web).host });
        if (await ui.confirm({ title: why, text: words ? `${words}\n${go}` : go, confirm: t('Open') })) void this.#open(web);
    }

    /** No account is linked to Telegram: the way to link one, and the browser. */
    async #unlinked(web: string): Promise<void> {
        const { ui, state } = this.#store;
        const g = gateways(this.#store);
        const title = t('Telegram is not linked');
        const order = [state.activeAccount, ...state.accounts].filter((acc) => acc && !isGuestAccount(acc) && state.connState[acc] === 'connected');
        for (const acc of order) {
            const gateway = g.list(acc).find((x) => x.kind === 'telegram' && needsLink(x));
            if (!gateway) continue;
            const answer = web
                ? await ui.choose({ title, confirm: t('Link…'), alternate: t('Open in browser') })
                : (await ui.confirm({ title, confirm: t('Link…') })) && 'confirm';
            if (answer === 'alternate') void this.#open(web);
            if (answer !== 'confirm') return;
            const name = gateway.name || networkName(gateway.kind);
            if (gateway.registers) ui.open('gateway-register', { acc, jid: gateway.jid, name });
            else ui.open('adhoc', { acc, jid: gateway.jid, name, node: LINK_NODE });
            return;
        }
        const text = order.length ? t('No {network} gateway on this server.', { network: networkName('telegram') }) : undefined;
        if (!web) return ui.toast(title, 5000);
        if (await ui.confirm({ title, text, confirm: t('Open in browser') })) void this.#open(web);
    }
}

/** A group's address at the gateway: its id with Telegram's -100, as the gateway writes it. */
function groupJid(id: string, gateway: string): string {
    return `-100${id}@${gateway}`;
}

/** A group's, a channel's or a topic's address: a negative number, where a person's is a positive one. */
function isGroup(jid: string): boolean {
    return /^-\d+(?:\.\d+)?@/.test(jid);
}

/** Whether a row stands for a chat we have: a person's always, a group's while we are in it or on the way in, not once it is left or refused. */
function within(row: ChatEntry | undefined): boolean {
    if (!row?.groupchat) return !!row;
    return inRoom(row) && row.room_state !== 'error' && row.room_state !== 'disconnected';
}

/** The topic whose room `jid` is; '' for any other. */
function topicOf(jid: string): string {
    return /^-\d+\.(\d+)@/.exec(jid)?.[1] ?? '';
}

/** The link as the question before it names it: its https form, or the person's id. */
function telegramUri(link: TelegramLink): string {
    return telegramWebAddress(link) || (link.kind === 'user' ? `tg://user?id=${link.id}` : '');
}

function notFound(err: unknown): boolean {
    return (errorCondition(err) || conditionOf(rawReason(err))) === 'item-not-found';
}

/** The command's state once its request is answered. */
function answered(command: AdhocCommand): Promise<AdhocState> {
    if (!command.state.busy) return Promise.resolve(command.state);
    return new Promise((resolve) => {
        const off = command.subscribe((s) => {
            if (s.busy) return;
            off();
            resolve(s);
        });
    });
}

/** Join a room from its row or its page: a Telegram group's by `rejoin`, any other's by `join`. */
export function joinRow(store: Store, acc: string, jid: string, join: () => void): void {
    if (isGroup(jid) && telegramLinks(store).gatewayOf(acc, jid)) void telegramLinks(store).rejoin(acc, jid, join);
    else join();
}

export function telegramLinks(store: Store): TelegramLinks {
    return store.feature('telegram-links', (s) => new TelegramLinks(s));
}
