import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import type { OxKeyTrust, OxTrust } from '../generated/api.js';
import { attachment, nowUs } from './fixtures.js';
import { MockRefusal, findMockHandler, mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * libtacky's modules `ox` (OpenPGP) and `chatmail` (Delta Chat), as 1.5.0 has
 * them: both built, both off until the account's setting is 1, every method
 * answering {TACKY MODULE_OFF ...} meanwhile.
 *
 * Pavel of another.im has a key; Nadia of example.org changed hers (the old
 * one revoked); Mira's of example.org has expired; nobody else has one. The Delta Chat world is the
 * gateway mail.another.im with Bob (verified), Erin (no key yet) and a group:
 *
 *     anotherim.backend.notify('mock', 'mail', {})              // the chats, the switch left as it is
 *     anotherim.backend.notify('mock', 'mailScanned', {})       // Dora takes our invite
 *     anotherim.backend.notify('mock', 'mailKeyChanged', {})    // Bob comes back with another key
 *     anotherim.backend.notify('mock', 'mailFile', {})          // the second mail of Bob's big file: its row is filled
 *     anotherim.backend.notify('mock', 'mailWait', {})          // an exchange with Erin is under way: a message waits
 *     anotherim.backend.notify('mock', 'mailSettling', {})      // the gateway has not answered yet
 *     anotherim.backend.notify('mock', 'pgpElsewhere', {})      // the account's key is on another device
 *     anotherim.backend.notify('mock', 'pgpOwnKey', {})         // another key comes onto the account's own list
 *     anotherim.backend.notify('mock', 'keyChangedRow', {})     // Pavel's OMEMO identity changed: the refused row
 */

export const MAIL_GATEWAY = 'mail.another.im';
/** A second one the server knows: its own contacts, nothing else. */
export const MAIL_GATEWAY_2 = 'mail2.another.im';
export const MAIL_BOB = `bob\\40example.org@${MAIL_GATEWAY}`;
export const MAIL_ERIN = `erin\\40example.org@${MAIL_GATEWAY}`;
export const MAIL_DORA = `dora\\40example.org@${MAIL_GATEWAY}`;
export const MAIL_GROUP = `weekend7hq@${MAIL_GATEWAY}`;

export const PGP_PEER = 'pavel@another.im';
export const PGP_CHANGED = 'nadia@example.org';
export const PGP_EXPIRED = 'mira@example.org';

export const PGP_OWN = '3F2A9C7E51B04D8866E1A7C2905DFB3418C6E07A';
const PGP_OWN_OTHER = 'B7710E4C93D25FA806C1DD4E8A2FF6190B35C94E';
/** The mock's backup code; a restore takes it alone. */
export const PGP_CODE = 'TWNK-VD5Y-MT3T-E1GS-DRDB-KVTW';

export const MAIL_INVITE = {
    code: `OPENPGP4FPR:${PGP_OWN}#a=ann%40another.im&n=Ann&i=Xq3vJ0w8TtYw2Zk5pLr9aA&s=mN4bV7cX1zQ8sD2fG6hJ9k`,
    link: `https://i.delta.chat/#${PGP_OWN}&a=ann%40another.im&n=Ann&i=Xq3vJ0w8TtYw2Zk5pLr9aA&s=mN4bV7cX1zQ8sD2fG6hJ9k`,
};
/** An invite of Erin's, for the join: her address, name and key. */
export const MAIL_ERIN_FPR = '91D0C5B2E47F6A3318AC20DE7F5B9641C8E3720D';
export const MAIL_ERIN_CODE = `OPENPGP4FPR:${MAIL_ERIN_FPR}#a=erin%40example.org&n=Erin&i=aB3dE5fG7hJ9kL1mN3pQ5r&s=sT7uV9wX1yZ3aB5cD7eF9g`;

const DAY = 86_400;
const MINUTE = 60_000_000;
const secs = () => Math.floor(Date.now() / 1000);

interface PgpWorld {
    status: { fpr: string; state: string; backup: boolean };
    /** A backup is on the server. */
    stored: boolean;
    keys: Map<string, OxTrust[]>;
    mail: { added: boolean; settling: boolean; keys: Map<string, { fpr: string; verified: boolean }>; offers: Map<string, string>; joining: Set<string>; members: string[]; name: string };
}

function key(fingerprint: string, over: Partial<OxTrust> = {}): OxTrust {
    return { fingerprint, trust: 'undecided', active: true, usable: true, revoked: false, encrypts: true, created: '2026-11-02T10:00:00Z', first_seen: secs() - 40 * DAY, ...over };
}

export function pgpWorld(ctx: Pick<MockContext, 'state' | 'acc'>): PgpWorld {
    const k = `pgp:${ctx.acc}`;
    let w = ctx.state.get(k) as PgpWorld | undefined;
    if (!w) {
        w = {
            status: { fpr: '', state: 'none', backup: false },
            stored: false,
            keys: new Map([
                [PGP_PEER, [key('6B1E0F92C4D83A5577E2B9104CF6A83D21E7950C')]],
                [
                    PGP_CHANGED,
                    [
                        key('D40C71AA95E3B2860F4D1C7E3390B8F56A21E7D3', { first_seen: secs() - 2 * 3600 }),
                        key('18F7C09E62B45D3AA1907E5CD8463BF207C9E51A', { trust: 'trusted', active: false, usable: false, revoked: true, encrypts: false, first_seen: secs() - 200 * DAY }),
                    ],
                ],
                [PGP_EXPIRED, [key('7A3390C1E58D42F6B0179EACD26538F4410BE7C9', { encrypts: false, created: '2024-12-01T10:00:00Z' })]],
            ]),
            mail: {
                added: false,
                settling: false,
                keys: new Map([[MAIL_BOB, { fpr: 'C2E95A1D07B8463FEE12B0497D6A3C85F0914E27', verified: true }]]),
                offers: new Map(),
                joining: new Set(),
                members: [MAIL_BOB, MAIL_DORA],
                name: 'Weekend',
            },
        };
        ctx.state.set(k, w);
    }
    return w;
}

const isOn = (ctx: MockContext, name: string) => ctx.settings.get(`${ctx.acc}\u001f${name}`) === '1';
const keyed = (ctx: MockContext) => isOn(ctx, 'openpgp_enabled') || isOn(ctx, 'chatmail_enabled');

function needOx(ctx: MockContext): PgpWorld {
    if (!keyed(ctx)) throw new MockRefusal('TACKY MODULE_OFF ox', 'ox is off for this account');
    return pgpWorld(ctx);
}

function needMail(ctx: MockContext): PgpWorld {
    if (!isOn(ctx, 'chatmail_enabled')) throw new MockRefusal('TACKY MODULE_OFF chatmail', 'chatmail is off for this account');
    return pgpWorld(ctx);
}

const chosen = (ctx: MockContext, jid: string) => ctx.settings.get(`${ctx.acc}\u001fopenpgp.chat.${jid}`) === '1';
const carried = (jid: string) => jid.replace(/\?join$/, '').endsWith(`@${MAIL_GATEWAY}`);

/**
 * How a send of ours to the chat is stored: `openpgp` in a chat set to it or
 * a carried one, null for any other chat; a refusal thrown as libtacky's.
 */
export function mockSeal(ctx: MockContext, jid: string): Partial<Message> | null {
    if (carried(jid)) {
        if (!isOn(ctx, 'chatmail_enabled')) throw new MockRefusal('MESSAGE CARRIER_OFF chatmail', 'this chat is encrypted by chatmail, which is off or not ready here: nothing is sent in the clear');
        const w = pgpWorld(ctx).mail;
        if (w.settling) throw new MockRefusal('CHATMAIL GATEWAY_UNKNOWN', `whether ${MAIL_GATEWAY} is a mail gateway is not known yet: try again in a moment`);
        if (jid.endsWith('?join') || w.keys.has(jid)) return { encryption: 'openpgp' };
        if (w.joining.has(jid)) return { encryption: 'openpgp', server_status: 'pending', fail_reason: 'key' };
        throw new MockRefusal('CHATMAIL NO_KEY', `no Delta Chat key is known for ${jid.split('@')[0]!.replace('\\40', '@')}: exchange invites with them first (chatmail invite, join); an ordinary mail address is not written to from here`);
    }
    if (!chosen(ctx, jid)) return null;
    if (!isOn(ctx, 'openpgp_enabled')) return { encryption: 'openpgp', server_status: 'failed', fail_reason: 'encrypt', error: 'this chat is set to OpenPGP, which is off: turn it on, or choose another encryption' };
    return { encryption: 'openpgp' };
}

function told(ctx: MockContext): void {
    const w = pgpWorld(ctx);
    ctx.emit('ox', 'State', { acc: ctx.acc, fpr: w.status.fpr, state: w.status.state });
}

// -- ox

mockHandler('ox.status', (_args, ctx) => ({ ...needOx(ctx).status }));

mockHandler('ox.ensure', (args, ctx) => {
    const w = needOx(ctx);
    if (w.status.state === 'elsewhere' && args.new !== true) throw new Error("the account's OpenPGP key is on another device: restore it with its backup code");
    if (w.status.state !== 'ready') w.status = { fpr: PGP_OWN, state: 'ready', backup: false };
    ctx.later(() => told(ctx));
    return w.status.fpr;
});

mockHandler('ox.backup', (_args, ctx) => {
    const w = needOx(ctx);
    if (w.status.state !== 'ready') throw new MockRefusal('OX NO_KEY', 'there is no OpenPGP key on this device');
    w.status.backup = true;
    w.stored = true;
    return { code: PGP_CODE, fpr: w.status.fpr };
});

mockHandler('ox.restore', (args, ctx) => {
    const w = needOx(ctx);
    if (!w.stored) throw new MockRefusal('OX NO_BACKUP', 'no key backup on the server');
    if (String(args.code ?? '').toUpperCase().replace(/[\s-]/g, '') !== PGP_CODE.replace(/-/g, '')) throw new MockRefusal('OX BAD_CODE', 'the backup code does not open the key backup');
    w.status = { fpr: PGP_OWN, state: 'ready', backup: true };
    ctx.later(() => told(ctx));
    return PGP_OWN;
});

function rows(ctx: MockContext, jid: string): OxTrust[] {
    const w = pgpWorld(ctx);
    if (jid !== ctx.acc) return w.keys.get(jid) ?? [];
    const own = w.status.fpr ? [key(w.status.fpr, { trust: 'trusted' })] : [];
    return [...own, ...(w.keys.get(ctx.acc) ?? [])];
}

mockHandler('ox.trust_list', (_args, ctx) => {
    needOx(ctx);
    return rows(ctx, ctx.jid) as unknown as JsonValue;
});

mockHandler('ox.trust', (args, ctx) => {
    const w = needOx(ctx);
    const fpr = String(args.fingerprint ?? '').toUpperCase();
    const list = w.keys.get(ctx.jid) ?? [];
    if (!list.some((k) => k.fingerprint === fpr)) throw new Error(`${ctx.jid} has no OpenPGP key ${fpr} here`);
    w.keys.set(ctx.jid, list.map((k) => (k.fingerprint === fpr ? { ...k, trust: String(args.state) as OxKeyTrust } : k)));
    ctx.later(() => ctx.emit('ox', 'TrustList', { acc: ctx.acc, jid: ctx.jid, trustList: rows(ctx, ctx.jid) as unknown as JsonValue }));
    return fpr;
});

mockHandler('ox.is_enabled', (_args, ctx) => (needOx(ctx), chosen(ctx, ctx.jid)));

mockHandler('ox.set_enabled', (args, ctx) => {
    needOx(ctx);
    const on = args.value === true || args.value === 1 || args.value === '1';
    ctx.settings.set(`${ctx.acc}\u001fopenpgp.chat.${ctx.jid}`, on ? '1' : '0');
    ctx.later(() => ctx.emit('ox', 'Enabled', { acc: ctx.acc, jid: ctx.jid, value: on }));
    return on;
});

mockHandler('ox.chat_state', (_args, ctx) => {
    const w = needOx(ctx);
    const list = w.keys.get(ctx.jid) ?? [];
    const good = list.filter((k) => k.active && k.encrypts && !k.revoked);
    const usable = good.filter((k) => k.trust !== 'untrusted');
    const reason = w.status.state === 'elsewhere' ? 'key_elsewhere' : w.status.state === 'none' ? 'no_key' : usable.length ? '' : good.length ? 'peer_untrusted' : list.length ? 'peer_key_unusable' : 'peer_no_key';
    return { jid: ctx.jid, enabled: chosen(ctx, ctx.jid), sendable: reason === '', reason, keys: usable.length };
});

// -- chatmail

const discoInfo = findMockHandler('disco.info');
mockHandler('disco.info', (args, ctx) => {
    const at = String(args.jid ?? '').toLowerCase();
    if (at !== MAIL_GATEWAY && at !== MAIL_GATEWAY_2) return discoInfo!(args, ctx);
    if (pgpWorld(ctx).mail.settling) throw new Error('disco info: timeout');
    return { identities: [{ category: 'gateway', type: 'smtp', name: 'Mail', lang: '' }], features: ['https://ns.another.im/mail/0'], forms: [] } as unknown as JsonValue;
});

mockHandler('chatmail.status', (_args, ctx) => {
    const w = needMail(ctx);
    return { fpr: w.status.fpr, gateway: w.mail.settling ? '' : MAIL_GATEWAY, gateways: w.mail.settling ? [] : [MAIL_GATEWAY, MAIL_GATEWAY_2], key_state: w.status.state };
});

mockHandler('chatmail.contact', (_args, ctx) => {
    const w = needMail(ctx).mail;
    const k = w.keys.get(ctx.jid);
    return {
        addr: ctx.jid.split('@')[0]!.replace('\\40', '@'),
        fpr: k?.fpr ?? '',
        prefer: k ? 'mutual' : 'nopreference',
        addrs: [ctx.jid.split('@')[0]!.replace('\\40', '@')],
        recommendation: k ? 'encrypt' : 'disable',
        source: k ? (k.verified ? 'verified' : 'autocrypt') : '',
        verified: k?.verified ?? false,
        offered: k?.verified ? (w.offers.get(ctx.jid) ?? '') : '',
        changed: k?.verified ? '' : (w.offers.get(ctx.jid) ?? ''),
        joining: w.joining.has(ctx.jid) ? 'requested' : '',
    };
});

function needKey(w: PgpWorld): void {
    if (w.status.state !== 'ready') throw new Error('no OpenPGP key yet: ox ensure first');
}

mockHandler('chatmail.invite', (args, ctx) => {
    const w = needMail(ctx);
    needKey(w);
    const group = args.room ? `&g=${encodeURIComponent(w.mail.name)}&x=weekend7hq` : '';
    return { code: MAIL_INVITE.code + group, link: MAIL_INVITE.link + group, fpr: PGP_OWN, expires: secs() + 7 * DAY };
});

function step(ctx: MockContext, jid: string, role: string, name: string, after: number, more: Record<string, JsonValue> = {}): void {
    ctx.later(() => ctx.emit('chatmail', 'SecureJoin', { acc: ctx.acc, jid, step: name, role, group: '', ...more }), after);
}

mockHandler('chatmail.join', (args, ctx) => {
    const w = needMail(ctx);
    needKey(w);
    const code = String(args.code ?? '');
    const m = /^(?:OPENPGP4FPR:|https:\/\/i\.delta\.chat\/#)([0-9A-F]{40})[#&](.*)$/i.exec(code.trim());
    const addr = m && new URLSearchParams(m[2]).get('a');
    if (!m || !addr) throw new MockRefusal('CHATMAIL SECUREJOIN BAD_CODE', 'not a Delta Chat invite: neither scheme');
    if (addr === ctx.acc) throw new Error('chatmail join: that is our own invite');
    const jid = `${addr.replace('@', '\\40')}@${MAIL_GATEWAY}`;
    const fpr = m[1]!.toUpperCase();
    const known = w.mail.keys.get(jid);
    if (known?.verified && known.fpr !== fpr && args.replace_key !== true) throw new MockRefusal('CHATMAIL KEY_DIFFERS', `this invite names another key for ${addr} than the one verified before`);
    addChat(ctx, jid, new URLSearchParams(m[2]).get('n') || addr);
    step(ctx, jid, 'joiner', 'request', 0);
    step(ctx, jid, 'joiner', 'request-with-auth', 1200);
    ctx.later(() => {
        w.mail.keys.set(jid, { fpr, verified: true });
        w.mail.joining.delete(jid);
        ctx.emit('chatmail', 'Verified', { acc: ctx.acc, jid, fpr });
    }, 2400);
    step(ctx, jid, 'joiner', 'done', 2400);
    return jid;
});

mockHandler('chatmail.accept_key', (args, ctx) => {
    const w = needMail(ctx).mail;
    const fpr = String(args.fpr ?? '');
    if (w.offers.get(ctx.jid) !== fpr) throw new MockRefusal('CHATMAIL NO_OFFER', `no such key is waiting for ${ctx.jid}: exchange an invite`);
    w.offers.delete(ctx.jid);
    w.keys.set(ctx.jid, { fpr, verified: true });
    ctx.later(() => ctx.emit('chatmail', 'Verified', { acc: ctx.acc, jid: ctx.jid, fpr }));
    return '';
});

mockHandler('chatmail.prefs', (_args, ctx) => (needMail(ctx), { classic: 'contacts', strangers: true, mdn: false }));

function group(ctx: MockContext): PgpWorld['mail'] {
    return needMail(ctx).mail;
}

mockHandler('chatmail.create_group', (args, ctx) => {
    const w = group(ctx);
    needKey(needMail(ctx));
    const members = (args.members as string[] | undefined) ?? [];
    const bad = members.find((m) => carried(m) && !w.keys.has(m));
    if (bad) throw new MockRefusal('CHATMAIL NO_MEMBER_KEY', `no key yet for ${bad.split('@')[0]!.replace('\\40', '@')}: exchange a message or an invite first`);
    w.name = String(args.name ?? '');
    w.members = members;
    addGroup(ctx);
    return MAIL_GROUP;
});

mockHandler('chatmail.add_member', (args, ctx) => {
    const w = group(ctx);
    const jid = String(args.jid ?? '');
    if (carried(jid) && !w.keys.has(jid)) throw new MockRefusal('CHATMAIL NO_MEMBER_KEY', `no key yet for ${jid.split('@')[0]!.replace('\\40', '@')}: exchange a message or an invite first`);
    if (!w.members.includes(jid)) w.members.push(jid);
    return '';
});

mockHandler('chatmail.remove_member', (args, ctx) => {
    const w = group(ctx);
    w.members = w.members.filter((m) => m !== String(args.jid ?? ''));
    return '';
});

mockHandler('chatmail.rename_group', (args, ctx) => {
    const w = group(ctx);
    w.name = String(args.name ?? '');
    const row = ctx.chats.find((c) => c.jid === `${MAIL_GROUP}?join`);
    if (row) {
        row.name = w.name;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    return '';
});

mockHandler('chatmail.set_group_avatar', () => '');

// -- the world

function msg(over: Partial<Message> & Pick<Message, 'timestamp' | 'is_outgoing'>): Message {
    return { edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'openpgp', ...over };
}

function put(ctx: MockContext, c: ChatEntry): void {
    const i = ctx.chats.findIndex((x) => x.jid === c.jid);
    if (i >= 0) ctx.chats[i] = c;
    else ctx.chats.push(c);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: c as unknown as JsonValue });
}

function entry(jid: string, name: string, last?: Message): ChatEntry {
    const room = jid.endsWith('?join');
    return {
        jid,
        name,
        source: room ? 'bookmarks' : 'roster',
        ...(room ? { room_state: 'joined' as const } : { subscription: 'both', carrier: 'chatmail' }),
        ...(room ? { carrier: 'chatmail' } : {}),
        groupchat: room,
        autojoin: room,
        last_activity: last?.timestamp ?? nowUs(),
        ...(last ? { last_message: last } : {}),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
    } as ChatEntry;
}

function addChat(ctx: MockContext, jid: string, name: string): void {
    if (ctx.chats.some((c) => c.jid === jid)) return;
    ctx.history[jid] ??= [];
    put(ctx, entry(jid, name));
}

function addGroup(ctx: MockContext): void {
    const jid = `${MAIL_GROUP}?join`;
    const w = pgpWorld(ctx).mail;
    const now = nowUs();
    ctx.history[jid] ??= [
        msg({ timestamp: now - 50 * MINUTE, is_outgoing: false, from_jid: `${MAIL_GROUP}/Bob`, nick: 'Bob', content: { type: 'text', body: 'Saturday at nine, by the station?' } }),
        msg({ timestamp: now - 44 * MINUTE, is_outgoing: true, content: { type: 'text', body: 'Fine with me.' }, server_status: '' }),
    ];
    put(ctx, entry(jid, w.name, ctx.history[jid]!.at(-1)));
}

function addWorld(ctx: MockContext): void {
    const w = pgpWorld(ctx).mail;
    if (w.added) return;
    w.added = true;
    const now = nowUs();
    // The rows as a device had them from Delta Chat's core 2.73 behind a relay: sender_fp
    // `pgp:<FPR>`, its own message ids, a picture with no size said and no thumbnail, its bytes
    // here already (`p2p:`), and a big file whose words came in a mail of their own before it.
    const fp = `pgp:${w.keys.get(MAIL_BOB)!.fpr}`;
    const bob = (minutes: number, content: Message['content']): Message =>
        msg({ timestamp: now - minutes * MINUTE, is_outgoing: false, from_jid: MAIL_BOB, sender_fp: fp, origin_id: `84ffc282-3211-46b8-8921-${String(minutes).padStart(12, '0')}@localhost`, content });
    ctx.history[MAIL_BOB] = [
        // One whose second mail never came.
        bob(3 * 24 * 60, { type: 'media', caption: '', attachments: [attachment({ url: '', name: 'old-map.pdf', size: 912_000, mime: 'application/pdf' })] }),
        bob(90, { type: 'text', body: 'Scanned your code, all fine here.' }),
        msg({ timestamp: now - 88 * MINUTE, is_outgoing: true, content: { type: 'text', body: 'Good to have you here, Bob.' }, server_status: '', remote_status: 'read' }),
        bob(80, { type: 'media', caption: 'From the harbour', attachments: [{ ...attachment({ url: `p2p:${'0d'.repeat(32)}/image_2026-12-24_12-24-17.png`, type: 'image', name: 'image_2026-12-24_12-24-17.png', size: 123_255, mime: 'image/png' }), width: 0, height: 0 }] }),
        // A big one comes in two mails and is one row: the words and what is to come, then the file in its place.
        bob(41, { type: 'media', caption: 'The whole route, a big one', attachments: [attachment({ url: '', name: 'route.gpx', size: 307_200, mime: 'application/octet-stream' })] }),
        msg({ timestamp: now - 12 * MINUTE, is_outgoing: false, from_jid: MAIL_BOB, untrusted_sender: true, content: { type: 'text', body: 'Writing from another computer.' } }),
        msg({ timestamp: now - 9 * MINUTE, is_outgoing: false, from_jid: MAIL_BOB, encryption: 'unreadable:urn:xmpp:openpgp:0', unreadable: 'waiting', content: { type: 'text', body: 'Encrypted message (Delta Chat)' } }),
    ];
    ctx.history[MAIL_ERIN] = [];
    put(ctx, entry(MAIL_BOB, 'Bob', ctx.history[MAIL_BOB]!.at(-2)));
    put(ctx, entry(MAIL_ERIN, 'Erin'));
    addGroup(ctx);
}

mockHandler('mock.mail', (_args, ctx) => {
    addWorld(ctx);
    return null;
});

mockStartup((ctx) => {
    if (ctx.scripted) addWorld(ctx);
});

mockHandler('mock.mailScanned', (_args, ctx) => {
    addWorld(ctx);
    addChat(ctx, MAIL_DORA, 'Dora');
    step(ctx, MAIL_DORA, 'inviter', 'auth-required', 0);
    ctx.later(() => {
        pgpWorld(ctx).mail.keys.set(MAIL_DORA, { fpr: '5E11A90C37D2B4F86C70E2951DAB3F4478C6052B', verified: true });
        ctx.emit('chatmail', 'Verified', { acc: ctx.acc, jid: MAIL_DORA, fpr: '5E11A90C37D2B4F86C70E2951DAB3F4478C6052B' });
    }, 800);
    step(ctx, MAIL_DORA, 'inviter', 'done', 800);
    return null;
});

mockHandler('mock.mailFile', (_args, ctx) => {
    const rows = ctx.history[MAIL_BOB] ?? [];
    const i = rows.findLastIndex((m) => m.content?.attachments?.some((a) => !a.url));
    if (i < 0) return null;
    const m = rows[i]!;
    const now: Message = { ...m, content: { ...m.content!, attachments: m.content!.attachments!.map((a) => ({ ...a, url: `p2p:${'bb'.repeat(32)}/${a.name}` })) } };
    rows[i] = now;
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: MAIL_BOB, timestamp: now.timestamp, message: now as unknown as JsonValue });
    return null;
});

/** A mail in Bob's name that neither his domain nor a key of his signed (libtacky 1.5): the notice of it. */
mockHandler('mock.mailUnsigned', (_args, ctx) => {
    addWorld(ctx);
    const m = msg({ timestamp: nowUs(), is_outgoing: false, from_jid: MAIL_BOB, encryption: 'unreadable:urn:xmpp:openpgp:0', content: { type: 'text', body: 'Encrypted message (Delta Chat)' } });
    ctx.history[MAIL_BOB]!.push(m);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: MAIL_BOB, message: m as unknown as JsonValue });
    return null;
});

mockHandler('mock.mailFailed', (_args, ctx) => {
    step(ctx, MAIL_ERIN, 'joiner', 'failed', 0, { reason: 'key_mismatch' });
    return null;
});

mockHandler('mock.mailKeyChanged', (_args, ctx) => {
    const w = pgpWorld(ctx).mail;
    const fpr = '0AF35C7718D9E2B6C441F08D5E9327BA6610CD94';
    w.offers.set(MAIL_BOB, fpr);
    ctx.emit('chatmail', 'KeyChanged', { acc: ctx.acc, jid: MAIL_BOB, fpr, old: w.keys.get(MAIL_BOB)!.fpr, verified: true });
    return null;
});

mockHandler('mock.mailWait', (_args, ctx) => {
    pgpWorld(ctx).mail.joining.add(MAIL_ERIN);
    step(ctx, MAIL_ERIN, 'joiner', 'request', 0);
    return null;
});

mockHandler('mock.mailSettling', (args, ctx) => {
    pgpWorld(ctx).mail.settling = args.on !== false;
    return null;
});

mockHandler('mock.pgpElsewhere', (_args, ctx) => {
    const w = pgpWorld(ctx);
    w.status = { fpr: PGP_OWN, state: 'elsewhere', backup: false };
    w.stored = true;
    if (keyed(ctx)) told(ctx);
    return null;
});

mockHandler('mock.pgpOwnKey', (_args, ctx) => {
    const w = pgpWorld(ctx);
    w.keys.set(ctx.acc, [key(PGP_OWN_OTHER, { first_seen: secs() - 60 })]);
    if (keyed(ctx)) told(ctx);
    return null;
});

mockHandler('mock.keyChangedRow', (args, ctx) => {
    const jid = String(args.jid ?? PGP_PEER);
    const row = msg({ timestamp: nowUs(), is_outgoing: false, from_jid: jid, encryption: 'omemo', unreadable: 'key_changed', content: { type: 'text', body: '[OMEMO] The identity key of the sender changed' } });
    (ctx.history[jid] ??= []).push(row);
    const c = ctx.chats.find((x) => x.jid === jid);
    if (c) put(ctx, { ...c, last_message: row, last_activity: row.timestamp, unread: c.unread + 1 });
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    ctx.emit('notify', 'Notify', { acc: ctx.acc, jid, body: row.content!.body ?? '', unreadable: 'key_changed', unread: (c?.unread ?? 0) + 1, timestamp: row.timestamp });
    return null;
});
