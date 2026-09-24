import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * The `muc3` module's side of the world (MUC3.md §2): one persistent channel
 * the account is in, `team@channels.another.im`, semi-anonymous so the hidden
 * JIDs, the PIDs and `whois` all have something to show; the account owns it
 * and moderates it, so every verb of the member menu has someone to be tried
 * on. The channel's row and history are in `fixtures.ts` with the rest of the
 * world; this file is the module's methods and events over it.
 */

export const CHANNEL = 'team@channels.another.im';
const ME = 'ann';
const MY_ID = 'p1a0b2c3';

interface Member {
    id: string;
    jid: string;
    nick: string;
    affiliation: string;
    role: string;
    role_expires: string;
    affiliation_expires: string;
}

interface Channel {
    name: string;
    subject: string;
    open: boolean;
    history: boolean;
    anonymity: 'none' | 'semi';
    password_protected: boolean;
    lifetime: 'persistent' | 'temporary';
    seq: number;
    members: Member[];
    /** `muc3#voice` (GROUPCALLS.md §2.4); the mock's `groupcall` keeps the count on the chat-list entry. */
    voice: 'text' | 'voice';
}

const TEAM: Channel = {
    name: 'Team',
    subject: 'Sprint 14 -- channels land this week',
    open: false,
    history: true,
    anonymity: 'semi',
    password_protected: false,
    lifetime: 'persistent',
    seq: 4821,
    voice: 'text',
    members: [
        { id: MY_ID, jid: 'ann@another.im', nick: ME, affiliation: 'owner', role: 'moderator', role_expires: '', affiliation_expires: '' },
        { id: 'p9d8e7f6', jid: 'pavel@another.im', nick: 'pavel', affiliation: 'admin', role: 'moderator', role_expires: '', affiliation_expires: '' },
        { id: 'p7f3a91c', jid: 'bob@other.tld', nick: 'bob', affiliation: 'member', role: 'visitor', role_expires: '2026-09-24T18:00:00Z', affiliation_expires: '' },
        { id: 'p3c4d5e6', jid: 'mira@example.org', nick: 'mira', affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '' },
        { id: 'pa1b2c3d', jid: 'guest@example.net', nick: 'guest', affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '2026-10-01T00:00:00Z' },
    ],
};

/**
 * A second channel for the voice work (GROUPCALLS.md §2.4): non-anonymous,
 * so the mesh has real JIDs and the header offers the call, and a voice
 * channel by kind, so the voice panel has somewhere to show. The account
 * owns it too, so the Voice channel switch has someone to flip it.
 */
export const VOICE_CHANNEL = 'lounge@channels.another.im';
const LOUNGE: Channel = {
    name: 'Lounge',
    subject: 'Voice channel: drop in',
    open: true,
    history: true,
    anonymity: 'none',
    password_protected: false,
    lifetime: 'persistent',
    seq: 12,
    voice: 'voice',
    members: [
        { id: MY_ID, jid: 'ann@another.im', nick: ME, affiliation: 'owner', role: 'moderator', role_expires: '', affiliation_expires: '' },
        { id: 'p9d8e7f6', jid: 'pavel@another.im', nick: 'pavel', affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '' },
        { id: 'p3c4d5e6', jid: 'mira@example.org', nick: 'mira', affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '' },
    ],
};

function channelsOf(ctx: MockContext): Record<string, Channel> {
    let all = ctx.state.get('muc3') as Record<string, Channel> | undefined;
    if (!all) {
        all = { [CHANNEL]: structuredClone(TEAM), [VOICE_CHANNEL]: structuredClone(LOUNGE) };
        ctx.state.set('muc3', all);
    }
    return all;
}

const bare = (jid: string) => jid.replace(/\?join$/, '');

function channel(ctx: MockContext, jid = ctx.jid): Channel {
    const c = channelsOf(ctx)[bare(jid)];
    if (!c) throw new Error('item-not-found: not a channel of this account');
    return c;
}

function me(c: Channel): Member {
    return c.members.find((m) => m.id === MY_ID)!;
}

/** The member list as the service shows it to us: JIDs only where §5.5.2 allows. */
function disclosed(c: Channel, m: Member): Member {
    const moderator = me(c)?.role === 'moderator';
    return c.anonymity === 'semi' && !moderator && m.id !== MY_ID ? { ...m, jid: '' } : m;
}

function info(jid: string, c: Channel, ctx?: MockContext): Record<string, JsonValue> {
    const mine = me(c);
    return {
        jid,
        name: c.name,
        subject: c.subject,
        members: c.members.length,
        open: c.open,
        history: c.history,
        anonymity: c.anonymity,
        password_protected: c.password_protected,
        lifetime: c.lifetime,
        seq: c.seq,
        my_id: mine?.id ?? '',
        my_nick: mine?.nick ?? '',
        my_affiliation: mine?.affiliation ?? 'none',
        my_role: mine?.role ?? '',
        encrypted: c.anonymity === 'none',
        voice: c.voice,
        voice_count: Number(ctx?.chats.find((x) => bare(x.jid) === jid)?.voice_count ?? 0),
    };
}

function find(c: Channel, target: string): Member {
    const id = target.replace(/^id:/, '');
    const m = c.members.find((x) => x.jid === target || x.id === id);
    if (!m) throw new Error('item-not-found');
    return m;
}

/** A §7.3 notification, with a fresh seq. */
function event(ctx: MockContext, jid: string, c: Channel, args: Record<string, JsonValue>): void {
    c.seq++;
    ctx.emit('muc3', 'Event', {
        acc: ctx.acc,
        jid,
        seq: c.seq,
        kind: '',
        target: '',
        target_jid: '',
        value: '',
        expires: '',
        actor: 'ann@another.im',
        reason: '',
        body: '',
        ...args,
    });
}

// -- reads ---------------------------------------------------------------

mockHandler('muc3.info', (_args, ctx) => info(bare(ctx.jid), channel(ctx), ctx));
mockHandler('muc3.members', (_args, ctx) => {
    const c = channel(ctx);
    return c.members.map((m) => disclosed(c, m)) as unknown as JsonValue;
});
mockHandler('muc3.refreshInfo', (_args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    ctx.later(() => ctx.emit('muc3', 'Info', { acc: ctx.acc, ...info(jid, c, ctx) }), 100);
    return '';
});
mockHandler('muc3.refreshMembers', (_args, ctx) => {
    const jid = bare(ctx.jid);
    channel(ctx);
    ctx.later(() => ctx.emit('muc3', 'Members', { acc: ctx.acc, jid }), 100);
    return '';
});
mockHandler('muc3.isChannel', (_args, ctx) => !!channelsOf(ctx)[bare(ctx.jid)]);
mockHandler('muc3.channels', (_args, ctx) => Object.keys(channelsOf(ctx)));
/** Anything on `channels.` speaks MUC3; the conference service does not. */
mockHandler('muc3.probe', (_args, ctx) => (/(^|@)channels\./.test(bare(ctx.jid)) ? 1 : 0));

// -- membership -----------------------------------------------------------

mockHandler('muc3.join', (args, ctx) => {
    const jid = bare(ctx.jid);
    const all = channelsOf(ctx);
    let c = all[jid];
    if (!c) {
        // A channel that does not exist is created, and the joiner owns it.
        c = {
            name: jid.split('@')[0] ?? jid,
            subject: '',
            open: false,
            history: true,
            anonymity: 'none',
            password_protected: false,
            lifetime: 'persistent',
            seq: 0,
            voice: 'text',
            members: [{ id: MY_ID, jid: ctx.acc, nick: String(args.nick ?? ME), affiliation: 'owner', role: 'moderator', role_expires: '', affiliation_expires: '' }],
        };
        all[jid] = c;
    } else if (args.nick) {
        me(c).nick = String(args.nick);
    }
    if (!ctx.chats.some((x) => bare(x.jid) === jid)) {
        const chat: ChatEntry = {
            jid,
            name: c.name,
            kind: 'muc3',
            groupchat: true,
            autojoin: true,
            source: 'bookmarks',
            room_state: 'joined',
            last_activity: Date.now() * 1000,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
            pinned: 0,
        };
        ctx.chats.push(chat);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.later(() => ctx.emit('muc3', 'Joined', { acc: ctx.acc, jid, seq: c!.seq }), 50);
    return '';
});

mockHandler('muc3.leave', (_args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    const owners = c.members.filter((m) => m.affiliation === 'owner');
    if (owners.length === 1 && owners[0]!.id === MY_ID) throw new Error('not-allowed: a channel keeps at least one owner');
    delete channelsOf(ctx)[jid];
    const i = ctx.chats.findIndex((x) => bare(x.jid) === jid);
    if (i >= 0) ctx.chats.splice(i, 1);
    ctx.later(() => {
        ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid });
        ctx.emit('muc3', 'Left', { acc: ctx.acc, jid });
    }, 50);
    return '';
});

mockHandler('muc3.invite', (args, ctx) => {
    channel(ctx);
    if (!args.to) throw new Error('bad-request: no jid');
    return '';
});

// -- moderation -------------------------------------------------------------

mockHandler('muc3.affiliation', (args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    const m = find(c, String(args.target ?? ''));
    if (m.id === MY_ID) throw new Error('not-allowed: not on yourself');
    const value = String(args.value ?? '');
    const expires = String(args.expires ?? '');
    if (value === 'outcast' || value === 'none') {
        c.members = c.members.filter((x) => x !== m);
    } else {
        m.affiliation = value;
        m.affiliation_expires = expires;
        if (m.role === 'visitor' && !m.role_expires) m.role = value === 'member' ? 'participant' : 'moderator';
    }
    ctx.later(() => {
        event(ctx, jid, c, {
            kind: 'affiliation',
            target: m.id,
            target_jid: m.jid,
            value,
            expires,
            reason: String(args.reason ?? ''),
        });
        ctx.emit('muc3', 'Members', { acc: ctx.acc, jid });
    }, 150);
    return '';
});

mockHandler('muc3.role', (args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    const m = find(c, String(args.target ?? ''));
    if (m.id === MY_ID) throw new Error('not-allowed: not on yourself');
    if (m.affiliation === 'owner') throw new Error('not-allowed: an owner keeps their role');
    m.role = String(args.value ?? m.role);
    m.role_expires = String(args.expires ?? '');
    ctx.later(() => {
        event(ctx, jid, c, {
            kind: 'role',
            target: m.id,
            target_jid: m.jid,
            value: m.role,
            expires: m.role_expires,
            reason: String(args.reason ?? ''),
        });
        ctx.emit('muc3', 'Members', { acc: ctx.acc, jid });
    }, 150);
    return '';
});

mockHandler('muc3.nick', (args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    const mine = me(c);
    const nick = String(args.nick ?? '');
    if (!nick) throw new Error('bad-request: empty nick');
    mine.nick = nick;
    ctx.later(() => {
        event(ctx, jid, c, { kind: 'nick', target: mine.id, target_jid: mine.jid, value: nick });
        ctx.emit('muc3', 'Members', { acc: ctx.acc, jid });
    }, 100);
    return '';
});

mockHandler('muc3.subject', (args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    c.subject = String(args.subject ?? '');
    ctx.later(() => {
        ctx.emit('muc3', 'Subject', { acc: ctx.acc, jid, subject: c.subject });
        event(ctx, jid, c, { kind: 'subject', target: MY_ID, target_jid: ctx.acc, value: c.subject });
    }, 100);
    return '';
});

mockHandler('muc3.whois', (args, ctx) => {
    const c = channel(ctx);
    if (me(c).role !== 'moderator') throw new Error('forbidden');
    const m = find(c, String(args.id ?? ''));
    return { id: m.id, jid: m.jid };
});

// -- the owner form -----------------------------------------------------------

mockHandler('muc3.configGet', (_args, ctx) => {
    const c = channel(ctx);
    if (me(c).affiliation !== 'owner') throw new Error('forbidden');
    return {
        type: 'form',
        title: 'Channel configuration',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: ['http://jabber.org/protocol/muc#roomconfig'] },
            { var: 'muc#roomconfig_roomname', type: 'text-single', label: 'Name', value: [c.name] },
            { var: 'muc#roomconfig_membersonly', type: 'boolean', label: 'Invite only', value: [c.open ? '0' : '1'] },
            { var: 'muc#roomconfig_passwordprotectedroom', type: 'boolean', label: 'Password protected', value: [c.password_protected ? '1' : '0'] },
            { var: 'muc#roomconfig_roomsecret', type: 'text-private', label: 'Password', value: [] },
            { var: 'muc#roomconfig_persistentroom', type: 'boolean', label: 'Persistent', value: [c.lifetime === 'persistent' ? '1' : '0'] },
            {
                var: 'muc#roomconfig_whois',
                type: 'list-single',
                label: 'Who may see real addresses',
                desc: 'Fixed once the channel has history.',
                value: [c.anonymity === 'semi' ? 'moderators' : 'anyone'],
                options: [
                    { label: 'Moderators only', value: 'moderators' },
                    { label: 'Anyone', value: 'anyone' },
                ],
            },
        ],
    } as unknown as JsonValue;
});

mockHandler('muc3.configSet', (args, ctx) => {
    const jid = bare(ctx.jid);
    const c = channel(ctx);
    if (me(c).affiliation !== 'owner') throw new Error('forbidden');
    // The voice switch (GROUPCALLS.md §2.3): `-voice text|voice` beside, or instead of, the form.
    if (args.voice !== undefined) {
        if (args.voice !== 'text' && args.voice !== 'voice') throw new Error('bad-request: voice is text or voice');
        c.voice = args.voice;
        const chat = ctx.chats.find((x) => bare(x.jid) === jid);
        if (chat) {
            chat.voice = c.voice;
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
        }
    }
    const form = args.form as { fields?: Array<{ var?: string; value?: string[] }> } | undefined;
    const value = (v: string) => form?.fields?.find((f) => f.var === v)?.value?.[0];
    const whois = value('muc#roomconfig_whois');
    if (whois && (whois === 'moderators') !== (c.anonymity === 'semi') && c.seq > 0) {
        throw new Error('not-allowed: anonymity cannot change once the channel has history');
    }
    const name = value('muc#roomconfig_roomname');
    if (name !== undefined) c.name = name;
    const membersOnly = value('muc#roomconfig_membersonly');
    if (membersOnly !== undefined) c.open = membersOnly !== '1';
    const pw = value('muc#roomconfig_passwordprotectedroom');
    if (pw !== undefined) c.password_protected = pw === '1';
    const persistent = value('muc#roomconfig_persistentroom');
    if (persistent !== undefined) c.lifetime = persistent === '1' ? 'persistent' : 'temporary';
    ctx.later(() => ctx.emit('muc3', 'Info', { acc: ctx.acc, ...info(jid, c, ctx) }), 100);
    return '';
});
