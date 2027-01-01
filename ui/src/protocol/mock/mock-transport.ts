import { MOCK_READ_POINTS } from './big-room.js';
import { eventIds, giveChatIds, giveIds, giveStanzaIds, idsToStamps, rowId, stanzaId } from './ids.js';
import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../frames.js';
import { mockExpiry } from './ephemeral.js';
import { MOCK_LINK_PREVIEWS, mockPreviewsFor } from './link-previews.js';
import type { Attachment, ChatEntry, DeviceLink, Message, MessageContent, RosterItem, StorageStatus } from '../model.js';
import type { Transport, TransportFiles } from '../transport.js';
import { deviceLoginUri, parseXmppUri } from '../xmpp-uri.js';
import { ACCOUNT, AVATARS, CHATS, HISTORY, ROSTER, attachment, nowUs, share } from './fixtures.js';
import { findMockHandler, mockHandler, mockStartups, mockWorld, type MockContext, refusalFrame } from './handlers.js';
import './features.js';
import { mockLinkVerified, mockMemberKeys, mockPeerHasOmemo } from './omemo.js';
import { mockSeal } from './openpgp.js';
import { matrixSeal } from './matrix.js';
import { mockAddedRoomMembers, mockGatewayRoom, mockRoomMembers } from './rooms.js';
import { keepRevision, mockLooking } from './chat.js';
import { makeEncryptedLobbies } from './mux.js';
import { behindMockGateway, dropMockGateways } from './people.js';
import { mockSecurity } from './call-security.js';
import { mockBookmarkExtras } from './contacts.js';
import { quickOf } from './quick-replies.js';
import { mockAnonymous } from './guests.js';
import { MOCK_CEB_MESSAGES, checkMockCebPassword, mockCebOmemoChoice, readMockCebHeader } from './conversations.js';
import { wireBool } from '../coerce.js';
import { toBase64 } from '../bytes.js';
import { NO_PERSONAL_STORAGE, mockNoPersonalStorage, mockSelfChat } from './sync.js';
import { mockCertRefusesConnect } from './certificates.js';
import { failureDetail, failureFor, mockFailRequest, parseFailures, refuseJoin, type MockFailures } from './fail.js';

/**
 * A backend that answers in the page, so the UI can be built and tested before
 * Tacky runs under Emscripten (plan stage 5).
 *
 * It is a **stand-in, not a simulator**: it implements the frame protocol
 * faithfully -- every token gets exactly one reply, an unimplemented method
 * gets an `error` frame rather than silence, events are broadcast the way the
 * real backend broadcasts them -- and it implements the *semantics* only far
 * enough to drive the views. Anything it invents is in `fixtures.ts`.
 *
 * Two behaviours are deliberate and worth keeping when this is deleted:
 *
 * - replies are delivered on a later task, never synchronously inside `send`,
 *   so a view that depends on synchronous return breaks here rather than in a
 *   browser against the real worker;
 * - `unknownMethodsError` defaults on, which is the every-token-gets-a-reply rule (libtacky's docs/using.md): a method we do
 *   not implement must still answer its token.
 */
/** The stanza limit the mock's stream holds to: libtacky's 256 KiB fallback. */
const MOCK_MAX_STANZA = 262144;

/**
 * Notifies in libtacky's schema that a request's token reaches all the same:
 * a refusal there and then is answered (tacky_call routes it to -onerror),
 * going ahead is not, since the method never calls -command (anotherim-js#203).
 */
const ANSWERS_REFUSAL_ONLY: ReadonlySet<string> = new Set(['account.enable']);

export class MockTransport implements Transport {
    #onFrame: ((frame: InboundFrame) => void) | null = null;
    #chats: ChatEntry[] = structuredClone(CHATS);
    /** `twins`: the second account lists a few of the first's 1:1 chats too. */
    #twins = false;
    #history: Record<string, Message[]> = structuredClone(HISTORY);
    #timers = new Set<ReturnType<typeof setTimeout>>();
    #accounts = new Set<string>([ACCOUNT]);
    #enabled = new Set<string>([ACCOUNT]);
    /** The accounts `account disconnect` holds off for this run. */
    #disconnected = new Set<string>();
    #passwords = new Map<string, string>([[ACCOUNT, 'hunter2']]);
    /** A Conversations import is running (account import_conversations_backup): a second is refused. */
    #cebRunning = false;
    /** The pause between the mock import's progress events, ms. */
    cebStepMs = 120;
    /** Each account's stored `websocket_url`, as the real backend keeps it; absent means TCP. */
    #websocketUrls = new Map<string, string>();
    /** Each account's hand-named TCP endpoint (`host`, `port`, `tls` columns); absent means unset. */
    #hosts = new Map<string, string>();
    /** `file set_thumbnail`'s, by account and url. */
    #thumbs = new Map<string, { data: string; mime: string; width: number; height: number }>();
    #ports = new Map<string, number>();
    #tls = new Map<string, string>();
    /** Each account's route (`proxy`, `tor`, `i2p` columns); absent dials directly. */
    #routes = new Map<string, { proxy: string; tor: boolean; i2p: boolean }>();
    /** The accounts set to sign in over RFC 6120 SASL (`sasl2` 0); absent is SASL2, the default. */
    #olderSignIn = new Set<string>();
    /** The accounts whose sign-in pin says SASL2 was used (libtacky 1.3.8 `sasl2_used`): an enable over SASL2 sets it. */
    #sasl2Used = new Set<string>();
    #settings = new Map<string, string>([['theme', 'duck']]);
    #foundPlaintext = false;
    #omemo = new Map<string, boolean>();

    /**
     * Whether a chat's messages go out encrypted: what `omemo set_enabled`
     * last said, else tacky's default -- for a 1:1, on when the peer
     * announces an OMEMO device (every mock contact but Reed, whose client
     * has none: `mockPeerHasOmemo`), and for a room on when it is eligible,
     * as the mock's `tacky` is taken to be members-only and
     * non-anonymous, and a room joined from the sheet open to anyone.
     */
    #omemoOn(jid: string): boolean {
        if (this.#isRoom(jid)) return (this.#roomEligible(jid) || this.#roomHeld(jid)) && this.#omemo.get(bare(jid)) !== false;
        const set = this.#omemo.get(jid);
        if (set !== undefined) return set;
        return mockPeerHasOmemo(jid);
    }

    #isRoom(jid: string): boolean {
        return this.#chats.some((c) => c.groupchat && bare(c.jid) === bare(jid));
    }

    #roomEligible(jid: string): boolean {
        // A gateway's room (a Telegram group) never is: libtacky's reason `gateway`.
        return !mockGatewayRoom(bare(jid)) && this.#roomMembers(bare(jid)) !== null;
    }

    /**
     * A room's members, or null where OMEMO cannot be used: the fixtures'
     * rooms, and a MUX channel other than its lobby (mock/mux.ts adds its
     * room), an OMEMO room since 2026-11-28; the lobby stays open.
     */
    #roomMembers(room: string): string[] | null {
        if (this.#roomHeld(room) || this.#roomSilent(room)) return null;
        const fixed = mockRoomMembers(room);
        if (fixed) return fixed;
        const row = this.#chats.find((c) => c.groupchat && bare(c.jid) === room);
        if (!row?.mux_room || (bare(row.mux_room) === room && row.mux_encryption !== 'omemo' && this.#featureState.get(`mux-omemo:${room}`) !== true)) return null;
        return mockAddedRoomMembers(this.#context('omemo', { jid: room }), room);
    }

    /** A room encrypted before that can no longer be (mock.roomWasEncrypted). */
    #roomHeld(jid: string): boolean {
        return this.#featureState.get(`omemo-held:${bare(jid)}`) === true;
    }

    /** A room that has not said yet what it is (mock.roomSilent). */
    #roomSilent(jid: string): boolean {
        return this.#featureState.get(`omemo-silent:${bare(jid)}`) === true;
    }

    /** `omemo chat_state`, as tacky answers it. */
    #omemoState(jid: string): Record<string, JsonValue> {
        const room = this.#isRoom(jid);
        const explicit = this.#omemo.has(bare(jid));
        const enabled = this.#omemoOn(jid);
        if (room && this.#roomSilent(jid)) {
            // The user's off comes first (libtacky RoomUnheard).
            const off = this.#omemo.get(bare(jid)) === false;
            return { jid: bare(jid), enabled: !off, explicit, peer_supports: 'unknown', reason: off ? 'room_not_eligible' : 'mode_pending', profiles: [], legacy_jids: [] };
        }
        if (room) {
            const eligible = this.#roomEligible(jid);
            const reason = !eligible ? (enabled ? 'room_was_encrypted' : 'room_not_eligible') : enabled ? (explicit ? 'explicit' : 'default') : 'off_by_user';
            // A mixed room, to show OMEMO 2 + 0.3: its last member is on 0.3 alone.
            const members = this.#roomMembers(bare(jid)) ?? [];
            const legacy = members.slice(-1);
            return {
                jid: bare(jid),
                enabled,
                explicit,
                peer_supports: eligible ? 'yes' : 'no',
                reason,
                profiles: members.length ? ['v2', ...(legacy.length ? ['legacy'] : [])] : [],
                legacy_jids: legacy,
            };
        }
        const supports = mockPeerHasOmemo(jid) ? 'yes' : 'no';
        const reason = enabled ? (explicit ? 'explicit' : 'default') : explicit ? 'off_by_user' : 'peer_unsupported';
        return { jid, enabled, explicit, peer_supports: supports, reason, profiles: supports === 'yes' ? ['v2'] : [], legacy_jids: [] };
    }

    /** `omemo room_status`, as tacky answers it for the mock's rooms. */
    #roomStatus(acc: string, jid: string): Record<string, JsonValue> {
        const room = bare(jid);
        const members = this.#roomMembers(room);
        // A gateway's room has members too, and is still not eligible (`gateway`).
        const eligible = members !== null && !mockGatewayRoom(room);
        const left = this.#featureState.get(`omemo-left-out:${room}`) as { members: Array<{ jid: string; reason: string }>; sent: boolean } | undefined;
        // Attention first, then by JID, as libtacky orders them.
        const keyed = (members ?? [])
            .filter((m) => m !== acc)
            .map((m) => mockMemberKeys(this.#featureState, acc, m))
            .sort((a, b) => Number(b.attention) - Number(a.attention) || String(a.jid).localeCompare(String(b.jid)));
        return {
            jid: room,
            // A MUX room that says it is encrypted, or nothing yet, has no switch (mux SealedByOmemo).
            channel: this.#chats.some((c) => c.groupchat && bare(c.jid) === room && (['omemo', 'unknown', 'unsupported'].includes(c.mux_encryption ?? '') || c.mux_lobby_choice === 'required')),
            eligible,
            enabled: this.#omemoOn(room) || (this.#roomSilent(room) && this.#omemo.get(room) !== false),
            // Any other room is open to anyone and semi-anonymous, a server's default (issue #221).
            reasons: eligible ? [] : this.#roomSilent(room) ? ['unknown'] : mockGatewayRoom(room) ? ['gateway'] : ['not_members_only', 'anonymous'],
            members: keyed,
            attention: keyed.filter((m) => m.attention).length,
            offered: eligible || this.#omemoOn(room),
            member_list: eligible ? 'complete' : 'none',
            profile: '',
            // What the last send left out (mock.roomLeftOut), as tacky keeps it.
            unreachable: left?.members ?? [],
            unreachable_sent: !!left?.sent,
        } as unknown as Record<string, JsonValue>;
    }
    #calls = new Map<string, MockCall>();
    #callSeq = 0;
    #featureState = new Map<string, unknown>();
    #latencyMs: number;
    #autoScript: boolean;
    #storageStatus: StorageStatus;
    /** Whether the pretend server issues FAST tokens; off, `account.link_device` fails as it does against one that does not. */
    #fastTokens: boolean;
    /** The transfer folder, by path: what `files.put` left and `storage.export` wrote. */
    #xfer = new Map<string, Uint8Array>();
    #xferSeq = 0;

    /**
     * The page's side of the file bridge, in memory. Paths are made up but
     * behave: `put` is readable by `storage.import`, `storage.export` writes
     * where `scratch` said, `take` empties the slot.
     */
    readonly files: TransportFiles = {
        put: async (name, bytes) => {
            const path = `/xfer/${++this.#xferSeq}-${name}`;
            this.#xfer.set(path, bytes.slice());
            return path;
        },
        scratch: async (name) => `/xfer/${++this.#xferSeq}-${name}`,
        take: async (path) => {
            const bytes = this.#xfer.get(path);
            if (!bytes) throw new Error(`no such file ${path}`);
            this.#xfer.delete(path);
            return bytes;
        },
        drop: async (path) => {
            this.#xfer.delete(path);
        },
        // A file kept for the backend to send from: the same folder here,
        // under a name of its own, so a test can take it away.
        keep: async (name, bytes) => {
            const path = `/outbox/${++this.#xferSeq}-${name}`;
            this.#xfer.set(path, bytes.slice());
            return path;
        },
        // The shell's bound on that folder (`outbox.rs`): the oldest copies
        // -- here the earliest kept, the map keeping insertion order -- go
        // until the folder is under the cap, never one the page names.
        outboxTrim: async (cap, keep) => {
            const kept = new Set(keep);
            const copies = [...this.#xfer].filter(([path]) => path.startsWith('/outbox/'));
            let left = copies.reduce((n, [, b]) => n + b.length, 0);
            const pending = copies.filter(([path]) => kept.has(path)).reduce((n, [, b]) => n + b.length, 0);
            let removed = 0;
            let freed = 0;
            for (const [path, bytes] of copies) {
                if (left <= cap) break;
                if (kept.has(path)) continue;
                this.#xfer.delete(path);
                removed++;
                freed += bytes.length;
                left -= bytes.length;
            }
            return { removed, freed, left, pending };
        },
        outboxUsage: async () =>
            [...this.#xfer].filter(([path]) => path.startsWith('/outbox/')).reduce((n, [, b]) => n + b.length, 0),
    };

    /** The outbox's paths, oldest first, for a test that watches the bound. */
    get outboxPaths(): string[] {
        return [...this.#xfer.keys()].filter((p) => p.startsWith('/outbox/'));
    }

    /**
     * Whether this backend uploads a file from a path itself, as the Tauri
     * shells' does (`Transport.hostUploads`). Off by default: the mock
     * stands for the browser tab, whose page uploads.
     */
    readonly hostUploads: boolean;
    stageWaitMs = 0;

    /** Stands for the browser build's worker (`Transport.browser`): `?browser`, or a test. */
    readonly browser: boolean;

    /**
     * Why the pretend upload host refuses the next upload the backend makes
     * (`hostUploads`), or '' to take it. A test sets it.
     */
    uploadFailure = '';
    /** The MUX service makes encrypted rooms, from the start (`?enclobby`). */
    encryptedLobbies(): void {
        makeEncryptedLobbies();
    }

    /** A server with no gateway, no MUX service and so no web apps, as a new one is by default (`?plain`); for the page alone, the world being shared. */
    plainServer(): void {
        mockWorld.plain = true;
        dropMockGateways();
        this.#chats = this.#chats.filter((c) => !behindMockGateway(c.jid));
    }

    /** A room that has not said how it is encrypted: `upload_slot` answers when this settles. */
    slotWait: Promise<void> | null = null;
    /**
     * A file the backend uploads (`hostUploads`) stays at 9% (`?uploadhold`),
     * for a smoke shot of the ring with its numbers.
     */
    uploadHold = false;
    /** Why `message upload_slot` refuses, or '' to give a slot (`?slotfail`). */
    slotFailure = '';

    /**
     * `message upload_file` (a composer's file put up ahead of Send,
     * state/staging.ts): how long the pretend upload takes, its progress told
     * on the way, and why it fails, or '' to take it. `stageHold` keeps it
     * going at half way until a test lets it go (`releaseStaged`), for a
     * smoke shot of the tile's ring.
     */
    stageMs = 600;
    stageFailure = '';
    stageHold = false;
    /** How long each file of an album the backend uploads takes to go up (`#hostAlbum`). */
    albumStepMs = 30;
    /** An album the backend uploads stops with its first file up and its second half way (`?albumhold`). */
    albumHold = false;
    #heldStages: Array<() => void> = [];
    /** Every `message upload_file` asked, for a test. */
    readonly stagedCalls: Array<Record<string, JsonValue>> = [];
    /** The ids `file cancel` stopped. */
    readonly cancelledIds: number[] = [];
    #stages = new Map<number, (why: string) => void>();

    /** An event a test makes the backend say. */
    emitForTest(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#emit(module, name, args);
    }

    /** A failed row's upload asked of the page once more, as `retry_upload` does in a browser. */
    uploadNeededForTest(jid: string, row: Message): void {
        const own = (this.#history[jid] ?? []).find((m) => m.timestamp === row.timestamp);
        if (own) Object.assign(own, { server_status: 'uploading', encryption: row.encryption });
        this.#emit('message', 'UploadNeeded', { acc: String(row.from_jid ?? '').split('/')[0]!, chat: jid, timestamp: row.timestamp, path: row.content?.attachments?.[0]?.path ?? '' });
    }

    releaseStaged(): void {
        for (const go of this.#heldStages.splice(0)) go();
    }

    /**
     * Why the next `storage decrypt` fails, as a staging that ran out of
     * room does, or '' to let it run. A test sets it; `?decrypt=fail` too.
     */
    decryptFailure = '';

    /**
     * Each account's store does its one-time work at start, as an existing
     * store's first open after an update does (libtacky's index
     * builds): `storage <Upgrading>` with `done` 0 of 4 before the first
     * piece and after each but the last, `<Upgraded>` after the last, and
     * only then the account connects. `hold` stays at the second piece and
     * never finishes, for a screen that must not change under a check;
     * '' does none of it. `?upgrade` / `?upgrade=hold` set it.
     */
    storeUpgrade: '' | 'run' | 'hold' = '';

    /**
     * The requests refused on demand, `module.method` (or `module.*`) to
     * the reason (mock/fail.ts): `?fail=` at boot, `mock.fail` since.
     */
    readonly failures: MockFailures = new Map();

    /** The transfer folder's paths, for a test that wants it empty. */
    get xferPaths(): string[] {
        return [...this.#xfer.keys()];
    }

    constructor(
        options: {
            latencyMs?: number;
            autoScript?: boolean;
            storageStatus?: StorageStatus;
            accounts?: string[];
            fastTokens?: boolean;
            hostUploads?: boolean;
            browser?: boolean;
            /** A locked store's device slot (base64), for the desktop keyring's unlock. */
            deviceKey?: string;
            /** With `deviceKey`: the store was encrypted with it alone (`encrypt {key}`), no passphrase slot. */
            keyOnly?: boolean;
            /** A split store's main device slot (base64): the store was split with it (`split {mainKey}`), as an Android start leaves it. */
            mainKey?: string;
            /** Installation settings already stored. */
            settings?: Record<string, string>;
            /** This start found the plaintext store where an encrypted one was (libtacky 1.3.5 `storage info` foundPlaintext): said until it is encrypted. */
            foundPlaintext?: boolean;
            /** The one-time store upgrade at start (`storeUpgrade` below). */
            storeUpgrade?: '' | 'run' | 'hold';
            /** Every other account has three of the first's 1:1 chats too (`?twins`, `?long`), for the composer's "send as". */
            twins?: boolean;
            /**
             * No network (`?offline`): the accounts start in conn state
             * `offline`, as libtacky's do after the host's `set_online 0`,
             * until `conn set_online 1`; meanwhile sends stay pending and
             * what only the server answers waits (`#whileOffline`).
             */
            offline?: boolean;
            /** Requests refused on demand (`?fail=`, mock/fail.ts): `module.method[:reason]`, comma-separated. */
            fail?: string;
            /** `calls status` answered (`?nativecalls`): see `nativeCalls` below. */
            nativeCalls?: boolean;
        } = {},
    ) {
        if (options.fail) parseFailures(options.fail, this.failures);
        this.#twins = !!options.twins;
        this.#offline = !!options.offline;
        this.nativeCalls = !!options.nativeCalls;
        this.storeUpgrade = options.storeUpgrade ?? '';
        this.#deviceKey = options.deviceKey ?? '';
        this.#keyOnly = !!options.keyOnly && !!this.#deviceKey;
        if (options.mainKey) {
            this.#split = true;
            this.#mainKey = options.mainKey;
        }
        this.#foundPlaintext = !!options.foundPlaintext;
        this.hostUploads = options.hostUploads ?? false;
        this.browser = options.browser ?? false;
        this.#latencyMs = options.latencyMs ?? 0;
        this.#autoScript = options.autoScript ?? true;
        this.#storageStatus = options.storageStatus ?? 'plaintext';
        this.#fastTokens = options.fastTokens ?? true;
        // `accounts: []` is a fresh install, the one the welcome screen is for.
        if (options.accounts) {
            this.#accounts = new Set(options.accounts);
            this.#enabled = new Set(options.accounts);
        }
        // The mock's accounts signed in over SASL2 before: each has a pin.
        for (const a of this.#enabled) this.#sasl2Used.add(a);
        for (const [k, v] of Object.entries(options.settings ?? {})) this.#settings.set(k, v);
    }

    /** Move the store's state and tell the UI, as a finished migration would. */
    setStorageStatus(status: StorageStatus): void {
        this.#storageStatus = status;
        this.#emit('storage', 'MigrationComplete', {});
    }

    /**
     * `calls status` is answered (`?nativecalls`). Off, it is the method no
     * handler knows, as it was: the client takes that for an older backend
     * and a call in an engine with no peer connection of its own (WebKitGTK)
     * stays Mute and Hang up, which is what the smoke checks of the call
     * views expect. On, the answer is the desktop app's in-process webrtc
     * backend, so such a call offers the Camera and Share screen.
     */
    nativeCalls = false;
    /** The network is down (`offline`, or `conn set_online 0` since): see the option. */
    #offline = false;
    /** What waits for the network: confirmations of sends, answers only the server has. */
    #held: Array<() => void> = [];
    /** Accounts whose first session started (`#goOnline` runs the startups once). */
    #startedUp = new Set<string>();

    /**
     * What libtacky does with no network (conn state `offline`): a send is
     * stored and stays pending; `mam fulltext_supported` waits for a
     * session; `message search` is the store's (`both`) or fails at once
     * (`remote`). True when the call was answered (or held) here.
     *
     * The host's word on the network (`conn set_online`, LIVENESS.md §9)
     * moves it, whichever way the mock started: 0 takes every enabled
     * account to `offline`, 1 brings them back.
     */
    #whileOffline(module: string, method: string, args: Args, token: number | undefined): boolean {
        if (module === 'conn' && method === 'set_online') {
            const on = wireBool(args.online);
            if (on && this.#offline) this.#goOnline();
            if (!on && !this.#offline) this.#goOffline();
            if (token !== undefined) this.#send(['result', token, null]);
            return true;
        }
        if (!this.#offline) return false;
        if (module === 'mam' && method === 'fulltext_supported') {
            this.#held.push(() => token !== undefined && this.#send(['result', token, true]));
            return true;
        }
        if (module === 'message' && method === 'search') {
            if (args.source === 'remote') {
                if (token !== undefined) this.#send(['error', token, 'the account is not connected']);
                return true;
            }
            args.source = 'local';
        }
        return false;
    }

    #goOnline(): void {
        this.#offline = false;
        for (const acc of this.#enabled) {
            if (this.#disconnected.has(acc)) continue;
            this.#featureState.delete(`conn:${acc}`);
            this.#emit('conn', 'State', { acc, state: 'connecting' });
            this.#later(() => {
                this.#emit('conn', 'State', { acc, state: 'connected' });
                // A first session's start, as `start` runs it online.
                if (!this.#startedUp.has(acc)) {
                    this.#startedUp.add(acc);
                    for (const fn of mockStartups()) fn(this.#context('', { acc }));
                }
            }, 300);
        }
        const held = this.#held.splice(0);
        this.#later(() => held.forEach((fn) => fn()), 400);
    }

    #goOffline(): void {
        this.#offline = true;
        for (const acc of this.#enabled) {
            if (this.#disconnected.has(acc)) continue;
            this.#featureState.set(`conn:${acc}`, 'offline');
            this.#emit('conn', 'State', { acc, state: 'offline' });
        }
    }

    async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        // `message.tcl`'s start: an upload a previous run left `uploading`
        // never finished (a PUT is not resumable), so it is failed, for the
        // reader to retry (`failStaleUploads`).
        for (const rows of Object.values(this.#history)) {
            for (const m of rows) if (m.server_status === 'uploading') m.server_status = 'failed';
        }
        // The real backend emits for already-known accounts as taco is built,
        // before anyone has asked it anything -- not for a locked store,
        // whose accounts.db it cannot read yet.
        // With `storeUpgrade`, the store's one-time work comes first, the
        // account's start after it (its client is being built meanwhile).
        const upgradeMs = this.storeUpgrade ? 4 * 300 : 0;
        // A plaintext store found where an encrypted one was (libtacky 1.3.5):
        // the keyrings moved aside, and said so once at start.
        if (this.#foundPlaintext && this.#storageStatus === 'plaintext') {
            this.#later(() => this.#emit('storage', 'FoundPlaintext', { keyrings: ['keyring.aim.found-plaintext'] }));
        }
        for (const acc of this.#storageStatus === 'locked' ? [] : this.#accounts) {
            this.#later(() => this.#emit('account', 'Added', { acc }));
            if (this.storeUpgrade) {
                const total = 4;
                const pieces = this.storeUpgrade === 'hold' ? 2 : total;
                for (let done = 0; done < pieces; done++) {
                    this.#later(() => this.#emit('storage', 'Upgrading', { acc, step: 'indexes', done, total }), done * 300);
                }
                if (this.storeUpgrade === 'hold') continue;
                this.#later(() => this.#emit('storage', 'Upgraded', { acc, step: 'indexes' }), upgradeMs);
            }
            if (this.#offline) {
                // No network: the store opens, the session waits for one.
                this.#featureState.set(`conn:${acc}`, 'offline');
                this.#later(() => {
                    if (!this.#enabled.has(acc)) return;
                    this.#emit('account', 'Enabled', { acc });
                    this.#emit('conn', 'State', { acc, state: 'offline' });
                }, upgradeMs);
                continue;
            }
            this.#later(() => {
                if (!this.#enabled.has(acc)) return;
                this.#emit('account', 'Enabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'connecting' });
            }, upgradeMs);
            this.#later(() => {
                if (!this.#enabled.has(acc)) return;
                this.#emit('conn', 'State', { acc, state: 'connected' });
                // Once a run, as `#goOnline` asks: a network back later starts nothing again.
                this.#startedUp.add(acc);
                if (!this.reopened) for (const fn of mockStartups()) fn(this.#context('', { acc }));
            }, upgradeMs + 400);
        }
        if (this.#autoScript) {
            this.#later(() => this.#incoming(), 6000);
            this.#later(() => this.#incomingCall(), 20000);
        }
    }

    send(frame: OutboundFrame): void {
        const [module, method, args, token] = frame as [string, string, Args, number | undefined];
        // A copy, as the wire would make one: a row the app sent stays the
        // app's, whatever the handler keeps of it or the app does to it later.
        const sent = structuredClone(args ?? {});
        if (this.serialMs > 0) {
            // One request at a time, each taking `serialMs`, as libtacky's one
            // thread answers a phone's page (`?latency=`).
            const now = performance.now();
            this.#busyUntil = Math.max(now, this.#busyUntil) + this.serialMs;
            this.#later(() => this.#dispatch(module, method, sent, token), this.#busyUntil - now);
            return;
        }
        this.#later(() => this.#dispatch(module, method, sent, token));
    }

    /**
     * Every request answered `serialMs` after the one before it was (0: at
     * once): a backend on one thread, slow as a phone's, for timing what
     * the page draws while it waits (`?latency=8`, tools/perf/reopen-chromium.mjs).
     */
    serialMs = 0;

    /**
     * The page is one reloaded over a backend that ran on (`?reopened`): the
     * first session's start (the scripted subscription request, the
     * gateway's notices) happened before it, and is not told again.
     */
    reopened = false;
    #busyUntil = 0;

    async stop(): Promise<void> {
        for (const t of this.#timers) clearTimeout(t);
        this.#timers.clear();
        for (const c of this.#calls.values()) c.pc?.close();
        this.#calls.clear();
        this.#onFrame = null;
    }

    // -- dispatch ------------------------------------------------------

    #dispatch(module: string, method: string, args: Args, token: number | undefined): void {
        try {
            if (this.#whileOffline(module, method, args, token)) return;
            if (module === 'mock' && method === 'fail') {
                const rules = mockFailRequest(this.failures, args);
                if (token !== undefined) this.#send(['result', token, rules]);
                return;
            }
            if (this.#failed(module, method, args, token)) return;
            giveIds(this.#history);
            giveChatIds(this.#chats, this.#history);
            giveStanzaIds(this.#history);
            idsToStamps(module, method, args, this.#history);
            // What a feature's corner of the world does first, before the switch's own answer ("calls.accept:before").
            findMockHandler(`${module}.${method}:before`)?.(args, this.#context(module, args));
            let result: JsonValue | typeof UNIMPLEMENTED | Promise<JsonValue> = this.#call(module, method, args);
            if (module === 'message' && method === 'upload_file') result = this.#uploadFile(args);
            // The browser's worker moves no file itself: the slot is given and the PUT refused (libtacky's transfer.tcl). The page puts files up.
            if (module === 'file' && method === 'upload' && !this.hostUploads) throw new Error('PUT: no transfer backend');
            // A send's `file upload` under the host's id (Saved messages on a server with no
            // personal storage, state/uploads.ts `transientUpload`): the same pretend upload.
            if (module === 'file' && method === 'upload' && Number(args.id ?? 0) < 0 && !wireBool(args.personal)) {
                result = this.#uploadFile(args, wireBool(args.encrypt));
            }
            if (result === UNIMPLEMENTED) {
                const handler = findMockHandler(`${module}.${method}`);
                if (handler) result = handler(args, this.#context(module, args)) ?? null;
            }
            // An answer that comes later (the switch's uploads, a handler's archive page).
            if (result instanceof Promise) {
                result.then(
                    (r) => token !== undefined && this.#send(['result', token, structuredClone(r)]),
                    (err: unknown) => token !== undefined && this.#send(refusalFrame(token, err)),
                );
                return;
            }
            if (result === UNIMPLEMENTED) {
                // Every token gets a reply (libtacky's docs/using.md): never go quiet. A notify has no token to answer, so
                // the only honest thing left is to say so in the console.
                if (token === undefined) {
                    console.warn(`mock backend: no such notify ${module}.${method}`);
                } else {
                    this.#send(['error', token, `unimplemented method ${module}.${method}`]);
                }
                return;
            }
            // A copy too: a result is often a row the mock keeps (a message,
            // a chat) and goes on editing, where the real wire's never could.
            giveIds(this.#history);
            // A notify in libtacky's schema sent with a token (the guest's `account enable`)
            // hears its refusal (below) and nothing when it goes ahead, as libtacky answers it.
            if (token !== undefined && !ANSWERS_REFUSAL_ONLY.has(`${module}.${method}`)) this.#send(['result', token, structuredClone(result)]);
        } catch (err) {
            if (token !== undefined) this.#send(refusalFrame(token, err));
            else console.error(`mock backend: ${module}.${method} threw`, err);
        }
    }

    /**
     * A request a `?fail=` rule names, refused as libtacky refuses it
     * (mock/fail.ts): an error frame with the rule's reason; a room join
     * refused on the room's row as well, a moment later, as the room's
     * answer comes. True when the rule took the call.
     */
    #failed(module: string, method: string, args: Args, token: number | undefined): boolean {
        const reason = failureFor(this.failures, module, method);
        if (reason === undefined) return false;
        const name = `${module}.${method}`;
        const ctx = this.#context(module, args);
        if (name === 'bookmarks.item' && (args.autojoin === 1 || args.autojoin === true)) {
            // The bookmark is kept, its join refused: libtacky stores it, then hears the room.
            findMockHandler(name)?.({ ...args, autojoin: undefined } as Args, ctx);
            const row = this.#chats.find((c) => c.groupchat && bare(c.jid) === bare(String(args.jid ?? '')));
            if (row) {
                row.autojoin = true;
                row.room_state = 'joining';
                this.#emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
            }
            this.#later(() => refuseJoin(ctx, name, args, reason), 300);
            if (token !== undefined) this.#send(['result', token, null]);
            return true;
        }
        if (name === 'bookmarks.force_join' || name === 'muc.join') {
            this.#later(() => refuseJoin(ctx, name, args, reason), 300);
        }
        const detail = failureDetail(this.failures, module, method);
        if (token !== undefined) this.#send(detail ? ['error', token, reason, detail] : ['error', token, reason]);
        else console.warn(`mock backend: ${name} not carried out: ?fail= names it (${reason})`);
        return true;
    }

    #context(module: string, args: Args): MockContext {
        return {
            acc: String(args.acc ?? ACCOUNT),
            jid: String((module === 'message' ? args.chat : args.jid) ?? ''),
            chats: this.#chats,
            history: this.#history,
            settings: this.#settings,
            state: this.#featureState,
            emit: (m, n, a) => this.#emit(m, n, a),
            later: (fn, ms) => this.#later(fn, ms),
            scripted: this.#autoScript,
            pageUploads: !this.hostUploads,
            file: (path) => this.#xfer.get(path),
            account: (a) => (!this.#accounts.has(a) ? 'none' : this.#enabled.has(a) ? 'enabled' : 'disabled'),
            accounts: () => [...this.#accounts],
            reenable: (a) => {
                if (this.#enabled.has(a)) this.#call('account', 'enable', { acc: a });
            },
            memberRooms: (jid) =>
                this.#chats
                    .filter((c) => c.groupchat)
                    .map((c) => bare(c.jid))
                    .filter((room, i, all) => all.indexOf(room) === i && (this.#roomMembers(room) ?? []).includes(bare(jid))),
            roomStatusTold: (room) => {
                const a = String(args.acc ?? ACCOUNT);
                if (this.#isRoom(room)) this.#emit('omemo', 'RoomStatus', { acc: a, jid: bare(room), status: this.#roomStatus(a, room) });
            },
            encrypts: (jid) => this.#encrypts(jid),
        };
    }

    /**
     * Whether a row we send into the chat is stored OMEMO-encrypted
     * (Message.encryption `omemo`): the chat's OMEMO on (`#omemoOn`), and
     * not a gateway's contact or room, whose network carries no OMEMO.
     */
    #encrypts(jid: string): boolean {
        // A full JID is a secret chat's or a room's private message: their own way, not this.
        if (jid.includes('/')) return false;
        const domain = bare(jid).split('@')[1] ?? '';
        if (mockGatewayRoom(bare(jid)) || domain.startsWith('telegram.') || domain.startsWith('matrix.')) return false;
        return this.#omemoOn(bare(jid));
    }

    /*
     * `account.link_device`, in the real backend's words for each refusal. The
     * real one opens a second session and waits for the server's token; here
     * the token is minted on the spot, under a user agent id nobody has, and
     * the URI is the one the QR code shows. Nothing is remembered about it:
     * `add_from_uri` takes any well-formed link, as the real one stores what it
     * is given and finds out on connect.
     */
    #linkDevice(acc: string): DeviceLink {
        if (!this.#accounts.has(acc)) throw new Error(`Account doesn't exist: ${acc}`);
        if (!this.#passwords.get(acc)) throw new Error('Account holds no password: linking a device needs one');
        if (!this.#fastTokens) {
            throw new Error(
                'the server offers no FAST token for HT-SHA-256-NONE (XEP-0484); the device cannot be linked this way',
            );
        }
        const bytes = crypto.getRandomValues(new Uint8Array(48));
        const hex = [...bytes.subarray(32)].map((b) => b.toString(16).padStart(2, '0')).join('');
        const link = {
            jid: acc,
            token: btoa(String.fromCharCode(...bytes.subarray(0, 32))),
            // A UUID's shape, as the real backend's GenUserAgentId makes it;
            // not `crypto.randomUUID`, which an insecure dev origin lacks.
            ua: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
            mech: 'HT-SHA-256-NONE',
            ws: this.#websocketUrls.get(acc) ?? '',
            way: wayOf(this.#routes.get(acc)),
        };
        return { ...link, uri: deviceLoginUri(link) };
    }

    /*
     * `account.add_from_uri`: the linked-device add. The account holds no
     * password -- the token stands in for it -- and its `websocket_url` is
     * the link's `ws`. Refusals are `LoginUri parse`'s, word for word, so a
     * sheet tested here says the same against the real backend.
     */
    #addFromUri(text: string): string {
        const uri = parseXmppUri(text);
        if (!uri) throw new Error('not an xmpp: URI');
        if (uri.action !== 'login') {
            throw new Error(`not a device sign-in link (query type is "${uri.action}", not login)`);
        }
        if (!uri.jid.includes('@')) throw new Error('the link names no account');
        for (const key of ['token', 'ua', 'mech']) {
            if (!uri.params[key]) throw new Error(`the link is missing its ${key}`);
        }
        const acc = uri.jid;
        this.#accounts.add(acc);
        this.#passwords.delete(acc);
        this.#storeAccountFields(acc, { websocket_url: uri.params.ws ?? '' });
        // The link's OMEMO check runs once the account is up (`#connectLater`).
        this.#featureState.set(`linked:${acc}`, true);
        this.#emit('account', 'Added', { acc });
        return acc;
    }

    /*
     * `account.oauth_begin` / `oauth_finish -url`, in account.tcl's words:
     * `nooauth.example` offers no OAuth, `down.example` is not reached, a
     * domain ending in `ejabberd.example` answers ejabberd's own page, and any
     * other a XEP-0493 one. The finish checks the state in the URL, adds the
     * account with no password and enables it, as OAuthGranted does; with
     * `oauth_pending` (what begin answered) a backend that never began does.
     */
    #oauth = new Map<string, string>();
    /** The WebSocket each was begun with, which the account it makes has. */
    #oauthSocket = new Map<string, string>();
    /** The store's device slot (base64) and the passphrase its encrypt was given, for unlock. */
    #deviceKey = '';
    #passphrase = '';
    /** Encrypted with the device key as its only slot (`encrypt {key}`): no passphrase opens it. */
    #keyOnly = false;
    /** Split into two tiers (`split`); the main tier's slots. */
    #split = false;
    #mainKey = '';

    #oauthBegin(args: Args): JsonValue {
        const acc = String(args.acc ?? '');
        if (!/^[^@/\s]+@[^@/\s]+$/.test(acc)) throw new Error(`Invalid JID: ${acc}`);
        const domain = acc.slice(acc.indexOf('@') + 1);
        if (domain === 'nooauth.example') throw new Error('the server offers neither OAUTHBEARER nor X-OAUTH2');
        if (domain === 'down.example') throw new Error('timed out waiting for the server');
        const state = Math.random().toString(36).slice(2, 12);
        this.#oauth.set(acc, state);
        const redirect = String(args.redirect_uri ?? 'urn:ietf:wg:oauth:2.0:oob');
        const ejabberd = domain.endsWith('ejabberd.example');
        const q = new URLSearchParams({ client_id: String(args.client_id ?? 'libtacky'), redirect_uri: redirect, state });
        if (ejabberd) q.set('jid', acc);
        const page = ejabberd ? `https://${domain}:5443/oauth/authorization_token` : `https://${domain}/oauth/authorize`;
        const flow = ejabberd ? 'implicit' : 'code';
        // libtacky's carried sign-in, its verifier stood in for by the state.
        const websocket_url = this.#accounts.has(acc) ? '' : String(args.websocket_url ?? '');
        this.#oauthSocket.set(acc, websocket_url);
        const oauth_pending = `tp1.${btoa(JSON.stringify({ acc, flow, state, websocket_url }))}`;
        return { url: `${page}?${q.toString()}`, state, flow, redirect_uri: redirect, oauth_pending };
    }

    #oauthFinish(args: Args): JsonValue {
        const acc = String(args.acc ?? '');
        const back = new URL(String(args.url ?? ''));
        if (args.oauth_pending !== undefined) {
            // A backend that did not begin: the sign-in the host carried stands in.
            let carried: { acc?: string; state?: string; websocket_url?: string } = {};
            try {
                carried = JSON.parse(atob(String(args.oauth_pending).replace(/^tp1\./, ''))) as typeof carried;
            } catch {
                throw new Error('oauth_pending is not one oauth_begin answered');
            }
            if (carried.acc !== acc) throw new Error("oauth_pending is another account's sign-in");
            this.#oauth.set(acc, String(carried.state ?? ''));
            this.#oauthSocket.set(acc, String(carried.websocket_url ?? ''));
        }
        const state = this.#oauth.get(acc);
        if (!state) throw new Error(`No OAuth sign-in is under way for ${acc}: oauth_begin first`);
        if (back.searchParams.get('state') !== state) throw new Error('The state does not match the OAuth sign-in under way');
        this.#oauth.delete(acc);
        if (back.searchParams.get('error')) throw new Error(`the authorization server answered ${back.searchParams.get('error')}`);
        this.#accounts.add(acc);
        this.#passwords.delete(acc);
        const socket = this.#oauthSocket.get(acc);
        if (socket) this.#websocketUrls.set(acc, socket);
        this.#emit('account', 'Added', { acc });
        this.#enabled.add(acc);
        this.#emit('account', 'Enabled', { acc });
        this.#emit('conn', 'State', { acc, state: 'connecting' });
        this.#later(() => this.#emit('conn', 'State', { acc, state: 'connected' }), 500);
        return acc;
    }

    /** The columns `account.add` and `account.set` write; "" clears, as tacky stores it NULL. */
    #storeAccountFields(acc: string, args: Args): void {
        // account.tcl's ValidateFields: off on an account that used SASL2
        // needs the confirmation, refused before anything is stored.
        const off = 'sasl2' in args && (args.sasl2 === false || args.sasl2 === 0 || args.sasl2 === '0');
        const confirmed = args.confirm_downgrade === true || args.confirm_downgrade === 1 || args.confirm_downgrade === '1';
        if (off && this.#sasl2Used.has(acc) && !confirmed) {
            throw new Error(
                'Invalid sasl2: this account has signed in over SASL2 (XEP-0388); turning it off (RFC 6120 SASL, where PLAIN under TLS is taken) needs -confirm_downgrade 1',
            );
        }
        if (off) this.#sasl2Used.delete(acc);
        if ('websocket_url' in args) {
            const url = String(args.websocket_url ?? '').trim();
            if (url) this.#websocketUrls.set(acc, url);
            else this.#websocketUrls.delete(acc);
        }
        if ('host' in args) {
            const host = String(args.host ?? '').trim();
            if (host) this.#hosts.set(acc, host);
            else this.#hosts.delete(acc);
        }
        if ('port' in args) {
            // `account.tcl` refuses anything but 1..65535 or ""; the mock
            // does the same, so a bad port is caught here and not there.
            const raw = args.port;
            if (raw === '' || raw === null || raw === undefined) this.#ports.delete(acc);
            else {
                const n = Number(raw);
                if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid port: ${String(raw)}`);
                this.#ports.set(acc, n);
            }
        }
        if ('proxy' in args || 'tor' in args || 'i2p' in args) {
            // proxy.tcl's checks, in its words, before anything is stored.
            const was = this.#routes.get(acc) ?? { proxy: '', tor: false, i2p: false };
            const on = (v: unknown) => v === true || v === 1 || v === '1';
            const proxy = 'proxy' in args ? String(args.proxy ?? '').trim() : was.proxy;
            const tor = 'tor' in args ? on(args.tor) : was.tor;
            const i2p = 'i2p' in args ? on(args.i2p) : was.i2p;
            if (proxy && !/^socks5:\/\//i.test(proxy)) throw new Error('Invalid proxy: it must start with socks5://');
            if (proxy && !/:\d+$/.test(proxy)) throw new Error('Invalid proxy: no port');
            if (tor && i2p) throw new Error('Invalid route: tor and i2p cannot both be set');
            if (proxy || tor || i2p) this.#routes.set(acc, { proxy, tor, i2p });
            else this.#routes.delete(acc);
        }
        if ('sasl2' in args) {
            const v = args.sasl2;
            if (v === '' || v === null || v === undefined || v === true || v === 1 || v === '1') this.#olderSignIn.delete(acc);
            else if (v === false || v === 0 || v === '0') this.#olderSignIn.add(acc);
            else throw new Error(`Invalid sasl2: ${String(v)} (0 or 1)`);
        }
        if ('tls' in args) {
            const tls = String(args.tls ?? '');
            if (tls !== '' && tls !== 'starttls' && tls !== 'direct') throw new Error(`Invalid tls: ${tls} (starttls or direct)`);
            if (tls) this.#tls.set(acc, tls);
            else this.#tls.delete(acc);
        }
    }

    #call(module: string, method: string, args: Args): JsonValue | typeof UNIMPLEMENTED | Promise<JsonValue> {
        const acc = String(args.acc ?? ACCOUNT);
        // `message.*` keys the conversation as `chat`, everything else as
        // `jid`, and this mock insists on the same one the real backend does.
        // Accepting either would be the friendlier choice and the wrong one:
        // the whole point of a mock the tests run against is that a call which
        // passes here passes there, and `taco`'s message module answers a `jid`
        // with `key "-chat" not known in dictionary` from somewhere deep
        // inside itself, long after the request was accepted.
        const jid = String((module === 'message' ? args.chat : args.jid) ?? '');
        switch (`${module}.${method}`) {
            case 'mock.incoming':
                // The scripted message, on demand: a page under `?quiet`, or
                // the console, asks for one when it wants one.
                this.#incoming();
                return null;
            /*
             * The next uploads the backend makes fail in `why`'s words (the
             * upload service's refusal), until asked again with `why` ''; with
             * `direct` a contact's device (`jid`/`device`) takes files
             * straight, as `message.p2p_target` names it, so the failure
             * offers to send it there (with "If the upload fails, send
             * directly" off) or does by itself. Under `?uploads`.
             *
             *     anotherim.backend.notify('mock', 'uploadFails', { why: 'the upload service refused it', jid: 'pavel@another.im', device: 'phone' })
             */
            case 'mock.uploadFails': {
                this.uploadFailure = String(args.why ?? 'the upload service refused it');
                if (jid) this.#featureState.set(`p2p:${jid}`, args.device ? `${bare(jid)}/${String(args.device)}` : '');
                return null;
            }
            /*
             * An account held in one connection phase (`state`: connecting,
             * authenticating, binding, waiting, offline, conn-error, ...) and
             * left there, as a server that answers slowly leaves it, with
             * `route` (tor, i2p, proxy; else direct) as its row's columns:
             * the rail's and the drawer's "authenticating via Tor…". An
             * account the mock has not got is added and enabled first, its
             * route stored before `<Added>` so the page reads it with the row.
             *
             *     anotherim.backend.request('mock', 'connPhase', { acc: 'tor@another.im', state: 'binding', route: 'tor' })
             *     anotherim.backend.request('mock', 'connPhase', { state: 'conn-error', code: 'TOKEN_UNUSABLE' })
             */
            case 'mock.connPhase': {
                const state = String(args.state ?? 'connecting');
                const route = String(args.route ?? '');
                const routed = { proxy: route === 'proxy' ? 'socks5://127.0.0.1:1080' : '', tor: route === 'tor', i2p: route === 'i2p' };
                if (route && route !== 'direct') this.#routes.set(acc, routed);
                else if (route === 'direct') this.#routes.delete(acc);
                this.#featureState.set(`conn:${acc}`, state);
                if (!this.#accounts.has(acc)) {
                    this.#accounts.add(acc);
                    this.#passwords.set(acc, 'pw');
                    this.#emit('account', 'Added', { acc });
                }
                if (!this.#enabled.has(acc)) {
                    this.#enabled.add(acc);
                    this.#emit('account', 'Enabled', { acc });
                }
                this.#emit('conn', 'State', { acc, state });
                if (state === 'conn-error') this.#emit('conn', 'ConnError', { acc, message: String(args.message ?? 'connection refused'), ...(args.code ? { code: String(args.code) } : {}) });
                return null;
            }
            case 'mock.backlog': {
                // `count` older rows put under a chat's history, a minute
                // apart before its oldest: a long read for the window's
                // bound (state/history.ts `trim`) to have something to bound.
                const rows = (this.#history[jid] ??= []);
                const oldest = rows[0]?.timestamp ?? nowUs();
                const count = Number(args.count) || 0;
                const older: Message[] = Array.from({ length: count }, (_, i) => ({
                    timestamp: oldest - (count - i) * 60_000_000,
                    is_outgoing: false,
                    edited: false,
                    edited_ts: 0,
                    retracted: false,
                    reply_to_ts: 0,
                    reactions: {},
                    from_jid: jid,
                    content: { type: 'text', body: `Backlog ${i + 1} of ${count}.` },
                }));
                rows.unshift(...older);
                giveIds(this.#history);
                return null;
            }
            case 'account.list':
                // `{enabled: 1}` lists the enabled ones, as `account.tcl` filters.
                if ('enabled' in args) {
                    const on = Number(args.enabled) === 1;
                    return [...this.#accounts].filter((a) => this.#enabled.has(a) === on);
                }
                return [...this.#accounts];
            case 'account.remove':
                this.#accounts.delete(acc);
                this.#enabled.delete(acc);
                this.#olderSignIn.delete(acc);
                this.#sasl2Used.delete(acc);
                mockAnonymous(this.#featureState).delete(acc);
                this.#featureState.delete(`conn:${acc}`);
                this.#emit('account', 'Removed', { acc });
                return null;
            case 'account.get':
                return {
                    acc,
                    jid: acc,
                    enabled: this.#enabled.has(acc),
                    disconnected: this.#disconnected.has(acc),
                    resource: 'web',
                    password: this.#passwords.get(acc) ?? '',
                    websocket_url: this.#websocketUrls.get(acc) ?? '',
                    // As `tackyd-json` encodes the row: the port a number or null.
                    host: this.#hosts.get(acc) ?? '',
                    port: this.#ports.get(acc) ?? null,
                    tls: this.#tls.get(acc) ?? '',
                    ...(this.#routes.get(acc) ?? { proxy: '', tor: false, i2p: false }),
                    sasl2: !this.#olderSignIn.has(acc),
                    sasl2_used: this.#sasl2Used.has(acc),
                    sasl_floor: this.#sasl2Used.has(acc) ? 'scram' : '',
                };
            case 'account.add':
                this.#accounts.add(acc);
                // libtacky's anonymous account (guests): the server binds a JID of its own.
                if (args.anonymous === 1 || args.anonymous === true) mockAnonymous(this.#featureState).set(acc, String(args.nick ?? ''));
                if ('password' in args) this.#passwords.set(acc, String(args.password ?? ''));
                this.#storeAccountFields(acc, args);
                this.#emit('account', 'Added', { acc });
                return null;
            case 'account.set':
                if ('nick' in args && mockAnonymous(this.#featureState).has(acc)) mockAnonymous(this.#featureState).set(acc, String(args.nick ?? ''));
                this.#storeAccountFields(acc, args);
                return null;
            case 'account.reset_sasl_pin':
                this.#sasl2Used.delete(acc);
                return null;
            case 'account.link_device':
                return this.#linkDevice(acc) as unknown as JsonValue;
            case 'account.add_from_uri':
                return this.#addFromUri(String(args.uri ?? ''));
            case 'account.oauth_begin':
                return this.#oauthBegin(args);
            case 'account.oauth_finish':
                return this.#oauthFinish(args);
            case 'account.enable':
                // A client libtacky cannot build (`nostore.example`: the web build's
                // store refused, anotherim-js#172) refuses the enable itself.
                if (mockAnonymous(this.#featureState).has(acc) && /(^|\.)nostore\./.test(acc)) {
                    throw new Error('this build has no SQLCipher; only an unkeyed store can be opened');
                }
                if (this.#disconnected.delete(acc)) this.#emit('account', 'Connected', { acc });
                this.#enabled.add(acc);
                // The mock's server offers SASL2: a sign-in over it pins it.
                if (!this.#olderSignIn.has(acc) && !mockAnonymous(this.#featureState).has(acc)) this.#sasl2Used.add(acc);
                this.#emit('account', 'Enabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'connecting' });
                if (mockAnonymous(this.#featureState).has(acc)) {
                    this.#featureState.set(`conn:${acc}`, 'connecting');
                    // The guest's proof of work, solved inside the add (mock/guests.ts):
                    // progress, then the session; `slowpow.` keeps solving, `powfail.` is refused.
                    for (const [state, tries, at] of [['solving', 0, 20], ['progress', 40000, 80], ['progress', 90000, 150]] as const) {
                        this.#later(() => this.#emit('conn', 'PowProgress', { acc, state, difficulty: 4, tries, elapsed_ms: at }), at);
                    }
                    if (/(^|\.)slowpow\./.test(acc)) return null;
                    if (/(^|\.)powfail\./.test(acc)) {
                        this.#later(() => {
                            this.#featureState.set(`conn:${acc}`, 'disconnected');
                            this.#emit('conn', 'AuthError', { acc, message: 'The proof of work was not accepted', code: 'POW_REJECTED' });
                            this.#emit('conn', 'State', { acc, state: 'disconnected' });
                        }, 200);
                        return null;
                    }
                    // A server without SASL ANONYMOUS refuses the sign-in (`noanon.example`, any `noanon.` domain).
                    if (/(^|\.)noanon\./.test(acc)) {
                        this.#later(() => {
                            this.#featureState.set(`conn:${acc}`, 'disconnected');
                            this.#emit('conn', 'AuthError', { acc, message: 'The server offers no ANONYMOUS sign-in', code: 'NO_ANONYMOUS' });
                            this.#emit('conn', 'State', { acc, state: 'disconnected' });
                        }, 200);
                        return null;
                    }
                    this.#later(() => this.#emit('conn', 'PowProgress', { acc, state: 'solved', difficulty: 4, tries: 120000, elapsed_ms: 250 }), 250);
                    this.#later(() => {
                        this.#featureState.set(`conn:${acc}`, 'connected');
                        this.#emit('conn', 'Bound', { acc, jid: `guest-7f3a2c@${acc}/web` });
                        this.#emit('account', 'Ready', { acc, jid: `guest-7f3a2c@${acc}`, full: `guest-7f3a2c@${acc}/web`, nick: mockAnonymous(this.#featureState).get(acc) ?? '', guest: true });
                        this.#emit('conn', 'State', { acc, state: 'connected' });
                    }, 300);
                    return null;
                }
                this.#connectLater(acc, 500);
                return null;
            case 'account.disable':
                this.#disconnected.delete(acc);
                this.#enabled.delete(acc);
                this.#emit('account', 'Disabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return null;
            // XEP-0077's <remove/>, which the mock server grants: libtacky
            // disables the account before the server's answer, and keeps its
            // row for `remove`.
            case 'account.unregister':
                this.#disconnected.delete(acc);
                this.#enabled.delete(acc);
                this.#emit('account', 'Disabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return '';
            // Off for this run (kept enabled), and on again; a disabled one is refused.
            case 'account.disconnect':
                if (!this.#enabled.has(acc) || this.#disconnected.has(acc)) return '';
                this.#disconnected.add(acc);
                this.#emit('account', 'Disconnected', { acc });
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return '';
            case 'account.connect':
                if (!this.#enabled.has(acc)) throw new Error(`account connect: ${acc} is disabled; enable it first`);
                if (this.#disconnected.delete(acc)) this.#emit('account', 'Connected', { acc });
                this.#emit('conn', 'State', { acc, state: 'connecting' });
                this.#connectLater(acc, 500);
                return '';
            case 'account.disconnected':
                return this.#disconnected.has(acc);
            /*
             * XEP-0077's change, which the mock server grants: the new
             * password stored on success. The current one, when given, must
             * be the stored one, as the short stream libtacky signs in with
             * for it finds out (1.3.0-rc5).
             */
            case 'account.change_password': {
                if (!this.#accounts.has(acc)) throw new Error(`Account doesn't exist: ${acc}`);
                const next = String(args.password ?? '');
                if (!next) throw new Error('account change_password: -password is required');
                if ('old_password' in args && String(args.old_password ?? '') !== (this.#passwords.get(acc) ?? '')) {
                    throw new Error('The current password is not correct');
                }
                this.#passwords.set(acc, next);
                return '';
            }

            case 'storage.status':
                // A bare string, as `storage.tcl` returns it: `plaintext`,
                // `unlocked`, `locked`, `pending-encrypt`, `pending-decrypt`.
                return this.#storageStatus;
            case 'storage.info': {
                // The passphrase slot unless the store was encrypted with a
                // key alone; the device slot once a key was set.
                const plain = this.#storageStatus === 'plaintext' || this.#storageStatus === 'pending-encrypt';
                const slots = plain ? [] : [...(this.#keyOnly ? [] : ['passphrase']), ...(this.#deviceKey ? ['device'] : [])];
                const mainSlots = this.#split ? [...(this.#mainKey ? ['device'] : [])] : slots;
                return {
                    status: this.#storageStatus,
                    slots,
                    hardware: [],
                    autolock: 0,
                    autolockVerified: true,
                    split: this.#split,
                    tier: this.#storageStatus === 'unlocked' ? 'main' : this.#storageStatus === 'call' ? 'call' : 'none',
                    mainSlots,
                    mainHardware: [],
                    ...(plain && this.#foundPlaintext ? { foundPlaintext: true } : {}),
                };
            }
            case 'storage.unlock':
                // From `call` (close_main), a main-tier secret opens the main tier again.
                if (this.#storageStatus === 'call') {
                    const main = 'mainKey' in args ? String(args.mainKey) === this.#mainKey && !!this.#mainKey : String(args.passphrase ?? '') === 'hunter2' || (!!this.#passphrase && String(args.passphrase ?? '') === this.#passphrase);
                    if (!main) throw new Error('mainKey' in args ? 'incorrect key' : 'incorrect passphrase');
                    this.#closeMainWaits = false;
                    this.#storageStatus = 'unlocked';
                    this.#emit('storage', 'Unlocked', {});
                    this.#later(() => this.#fileSealed(), 50);
                    return null;
                }
                // Any unlock calls off a close that waits.
                this.#closeMainWaits = false;
                if (this.#storageStatus !== 'locked') throw new Error('storage is not locked');
                if ('key' in args) {
                    // The device slot, as storage.tcl's: 32 bytes, and only the one set.
                    if (!this.#deviceKey) throw new Error('storage has no key slot');
                    if (String(args.key) !== this.#deviceKey) throw new Error('incorrect key');
                } else if (this.#keyOnly || (String(args.passphrase ?? '') !== 'hunter2' && String(args.passphrase ?? '') !== this.#passphrase)) {
                    throw new Error('incorrect passphrase');
                }
                this.#storageStatus = 'unlocked';
                this.#emit('storage', 'Unlocked', {});
                return null;

            /*
             * The migration lifecycle, in `storage.tcl`'s words and order: a
             * request writes the marker (`pending-*`) for the next start, the
             * gate answers it with `encrypt`/`decrypt`, and `cancel_pending`
             * drops it. The real migration reports per staged file; three
             * steps are enough to move the bar.
             */
            case 'storage.request_encrypt':
                if (this.#storageStatus !== 'plaintext') throw new Error('storage is not plaintext');
                this.#storageStatus = 'pending-encrypt';
                return null;
            case 'storage.request_decrypt':
                if (this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                this.#storageStatus = 'pending-decrypt';
                return null;
            case 'storage.cancel_pending':
                if (this.#storageStatus === 'pending-encrypt') this.#storageStatus = 'plaintext';
                else if (this.#storageStatus === 'pending-decrypt') this.#storageStatus = 'unlocked';
                else throw new Error('nothing is pending');
                return null;
            case 'storage.set_device_key':
                if (this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                if (atob(String(args.key ?? '')).length !== 32) throw new Error('key must be exactly 32 bytes');
                this.#deviceKey = String(args.key);
                return null;
            case 'storage.clear_device_key':
                this.#deviceKey = '';
                return null;
            case 'storage.encrypt':
                // As storage.tcl: from a plaintext store, marked for it or not
                // (the marker is only what a restart would act on).
                if (this.#storageStatus !== 'pending-encrypt' && this.#storageStatus !== 'plaintext') throw new Error('storage is not plaintext');
                if ('key' in args) {
                    // The device slot as the first and only one.
                    if (atob(String(args.key ?? '')).length !== 32) throw new Error('key must be exactly 32 bytes');
                    this.#deviceKey = String(args.key);
                    this.#keyOnly = true;
                } else {
                    if (!String(args.passphrase ?? '')) throw new Error('a passphrase is required');
                    this.#passphrase = String(args.passphrase);
                }
                for (let done = 1; done <= 3; done++) this.#emit('storage', 'MigrateProgress', { done, total: 3 });
                this.#storageStatus = 'unlocked';
                this.#emit('storage', 'Unlocked', {});
                return null;
            case 'storage.split':
                if (this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                if (this.#split) throw new Error('storage is already split');
                if (!args.mainKey && !args.passphrase) throw new Error('split needs at least one of -passphrase, -pin or -mainKey');
                for (let done = 1; done <= 3; done++) this.#emit('storage', 'MigrateProgress', { done, total: 3 });
                this.#split = true;
                this.#mainKey = String(args.mainKey ?? '');
                this.#emit('storage', 'Split', {});
                return null;
            /*
             * The main tier closed again, the call tier kept (storage.tcl
             * close_main): `call`, and `<Locked> -reason main`. Not while a
             * call is up or ringing: answered `pending call`, and the close
             * comes by itself once none is, unless called off (`-cancel 1`,
             * or an unlock).
             */
            case 'storage.close_main': {
                if (wireBool(args.cancel)) {
                    this.#closeMainWaits = false;
                    return { closed: this.#storageStatus === 'call', pending: '' };
                }
                if (this.#storageStatus === 'call') {
                    this.#closeMainWaits = false;
                    return { closed: true, pending: '' };
                }
                if (this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                if (!this.#split) throw new Error('storage is not split');
                return this.#tryCloseMain();
            }
            case 'storage.destroy':
                // Every account and key gone; a fresh plaintext store.
                if (this.#storageStatus === 'plaintext') throw new Error('storage is plaintext');
                this.#closeMainWaits = false;
                for (const acc of [...this.#accounts]) this.#emit('conn', 'State', { acc, state: 'disconnected' });
                this.#accounts.clear();
                this.#enabled.clear();
                this.#deviceKey = this.#passphrase = this.#mainKey = '';
                this.#keyOnly = this.#split = false;
                this.#settings.clear();
                this.#storageStatus = 'plaintext';
                this.#emit('storage', 'Destroyed', {});
                return null;
            case 'storage.decrypt':
                // As storage.tcl: from `unlocked`, a decrypt marked for the
                // next start or not, split or not; both keyrings go with it.
                // `decryptFailure` (`?decrypt=fail`) refuses it as a failed staging
                // does, the store left encrypted.
                if (this.#storageStatus !== 'pending-decrypt' && this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                if (this.decryptFailure) throw new Error(this.decryptFailure);
                for (let done = 1; done <= 3; done++) this.#emit('storage', 'MigrateProgress', { done, total: 3 });
                this.#deviceKey = this.#passphrase = this.#mainKey = '';
                this.#keyOnly = this.#split = false;
                this.#storageStatus = 'plaintext';
                return null;

            /*
             * The backup file, in `storage.tcl`'s words: a locked store has no
             * key to read its files with, and a restore wants a fresh install
             * -- plaintext, no accounts -- and leaves it encrypted under the
             * backup's passphrase. The "file" is JSON in the transfer folder,
             * which stands in for the crate's format well enough to be refused
             * as "not a backup" when it is something else.
             */
            case 'storage.export': {
                if (this.#storageStatus === 'locked') throw new Error('storage is locked');
                const format = String(args.format ?? 'sealed');
                if (format !== 'sealed' && format !== 'plain') throw new Error('format must be sealed or plain');
                const passphrase = String(args.passphrase ?? '');
                if (format === 'sealed' && !passphrase) throw new Error('passphrase must not be empty');
                const path = String(args.path ?? '');
                if (!path) throw new Error('path must not be empty');
                const accounts = [...this.#accounts];
                const entries = [{ name: 'accounts.db', size: 40960 }, ...accounts.map((a) => ({ name: `${a}.aps`, size: 262144 }))];
                const file: MockBackup = {
                    aimbak: format === 'sealed' ? 2 : 0,
                    format: format === 'sealed' ? 'pie-sealed' : 'pie',
                    created: Math.floor(Date.now() / 1000),
                    passphrase: format === 'sealed' ? passphrase : '',
                    passwords: args.passwords !== false,
                    accounts,
                    ways: Object.fromEntries(
                        accounts.map((a) => {
                            const r = this.#routes.get(a) ?? { proxy: '', tor: false, i2p: false };
                            const login = format === 'sealed' && args.passwords !== false;
                            const proxy = login ? r.proxy : r.proxy.replace(/^(socks5:\/\/[^:]*):.*(@[^@]*)$/, '$1$2');
                            return [a, { ...r, proxy, pin: this.#sasl2Used.has(a), enabled: this.#enabled.has(a) }];
                        }),
                    ),
                    entries,
                };
                const bytes = new TextEncoder().encode(
                    format === 'plain' ? `<?xml version='1.0'?><!--mock-->${JSON.stringify(file)}` : JSON.stringify(file),
                );
                this.#xfer.set(path, bytes);
                const summary = { bytes: bytes.byteLength, accounts, entries };
                this.#emit('storage', 'Exported', { bytes: summary.bytes, entries: entries.length, accounts, format });
                return summary as unknown as JsonValue;
            }
            case 'storage.inspect_backup': {
                const file = this.#backupAt(String(args.path ?? ''));
                return {
                    version: file.aimbak,
                    created: file.created,
                    entries: file.aimbak === 1 ? file.entries.length : file.accounts.length,
                    encrypted: file.aimbak !== 0,
                    format: file.format,
                };
            }
            case 'storage.import': {
                if (this.#storageStatus !== 'plaintext') throw new Error('storage is not plaintext');
                if (this.#accounts.size) throw new Error('storage already has accounts');
                const passphrase = String(args.passphrase ?? '');
                if (!passphrase) throw new Error('passphrase must not be empty');
                if ('pin' in args && !String(args.pin ?? '')) throw new Error('pin must not be empty');
                const file = this.#backupAt(String(args.path ?? ''));
                if (file.aimbak !== 0 && file.passphrase !== passphrase) throw new Error('incorrect passphrase');
                // `enable` 0: every account comes back disabled, `enabled` naming those that were not.
                const enabled = file.accounts.filter((a) => file.ways?.[a]?.enabled ?? true);
                const connect = args.enable !== false && args.enable !== 0;
                for (const a of file.accounts) {
                    this.#accounts.add(a);
                    const way = file.ways?.[a];
                    if (way && (way.proxy || way.tor || way.i2p)) this.#routes.set(a, { proxy: way.proxy, tor: way.tor, i2p: way.i2p });
                    if (way?.pin) this.#sasl2Used.add(a);
                    if (connect && enabled.includes(a)) this.#enabled.add(a);
                }
                this.#storageStatus = 'unlocked';
                const bytes = this.#xfer.get(String(args.path))?.byteLength ?? 0;
                // The backup's settings in place of the store's; the mock's files hold none.
                this.#settings.clear();
                this.#emit('storage', 'Imported', { accounts: file.accounts });
                return { bytes, accounts: file.accounts, entries: file.entries, enabled } as unknown as JsonValue;
            }

            /*
             * A Conversations backup (mock/conversations.ts): the header read
             * for real, the rest taken on trust. An import makes the account
             * (enabled unless asked not to) as `account add` would, with no
             * history. The fixture account has an OMEMO identity here (device
             * 1, `omemo_device`) the backup's (4242) is not: its import is
             * refused unless `omemo` says `keep` (the messages alone) or
             * `replace` (`replace_omemo` its older name), as libtacky 1.4.1
             * refuses and answers.
             */
            case 'account.inspect_conversations_backup': {
                const path = String(args.path ?? '');
                const h = readMockCebHeader(this.#xfer.get(path), path);
                const exists = this.#accounts.has(h.jid);
                return { ...h, exists, omemo_device: exists && h.jid === ACCOUNT ? 1 : 0 } as unknown as JsonValue;
            }
            case 'account.import_conversations_backup': {
                const omemo = mockCebOmemoChoice(args.omemo, args.replace_omemo);
                const path = String(args.path ?? '');
                const h = readMockCebHeader(this.#xfer.get(path), path);
                const password = String(args.password ?? '');
                checkMockCebPassword(password);
                const exists = this.#accounts.has(h.jid);
                const here = exists && h.jid === ACCOUNT;
                if (here && !omemo) {
                    throw new Error(
                        `${h.jid} has an OMEMO identity here (device 1) that is not the backup's (device 4242); importing would replace it`,
                    );
                }
                const outcome =
                    omemo === 'keep'
                        ? { omemo: here ? 'kept' : 'left_out', device: 0, sessions: 0, devices: 0 }
                        : { omemo: here ? 'replaced' : 'imported', device: 4242, sessions: 2, devices: 2 };
                if (this.#cebRunning) throw new Error('a Conversations import is already running');
                this.#cebRunning = true;
                // libtacky's job: the phases told one after another, the
                // messages in steps, the answer at the end.
                const steps: Array<[string, number, number]> = [
                    ['decrypt', 1, 1],
                    ['read', 1, 1],
                    ['omemo', 1, 1],
                    ['accounts', 1, 1],
                    ...[0, 40, 80, 120].map((n): [string, number, number] => ['messages', n, MOCK_CEB_MESSAGES]),
                    ['finishing', 1, 1],
                ];
                return new Promise<JsonValue>((resolve) => {
                    steps.forEach(([phase, done, total], i) =>
                        this.#later(() => this.#emit('account', 'ConversationsImportProgress', { acc: h.jid, path, phase, done, total }), i * this.cebStepMs),
                    );
                    this.#later(() => {
                        this.#cebRunning = false;
                        if (!exists) {
                            this.#accounts.add(h.jid);
                            this.#passwords.set(h.jid, password);
                            this.#emit('account', 'Added', { acc: h.jid });
                        }
                        // Enabled as `account enable` enables one: it connects.
                        if (args.enable !== false && args.enable !== 0) this.#call('account', 'enable', { acc: h.jid });
                        this.#emit('account', 'ConversationsImported', {
                            acc: h.jid,
                            messages: MOCK_CEB_MESSAGES,
                            chats: 3,
                            omemo: outcome.omemo,
                            device: outcome.device,
                        });
                        resolve({
                            acc: h.jid,
                            app: h.app,
                            created: !exists,
                            messages: MOCK_CEB_MESSAGES,
                            duplicates: 0,
                            chats: 3,
                            skipped: 0,
                            ...outcome,
                        });
                    }, steps.length * this.cebStepMs);
                });
            }

            case 'chatlist.get':
                // The fixtures are one account's chats: the first the mock
                // knows (the fixture account, or the first one added to a
                // fresh install). Any other account has none, so the
                // list, which shows every account's at once, has no twins.
                if (acc === [...this.#accounts][0]) return this.#sortedChats() as unknown as JsonValue;
                // `?twins`: every other account shares three of the first's 1:1 chats, for "send as".
                if (this.#twins && this.#accounts.has(acc)) {
                    return this.#sortedChats()
                        .filter((c) => !c.groupchat && !c.kind?.match(/secret|mtproto/) && c.jid !== acc && c.jid !== [...this.#accounts][0] && !c.jid.endsWith('telegram.example.org'))
                        .slice(0, 3)
                        .map((c) => ({ ...c, unread: 0, unread_mentions: 0, pinned: false })) as unknown as JsonValue;
                }
                return [] as unknown as JsonValue;
            case 'roster.get':
                // The fixture, or this transport's copy once roster item changed it (mock/contacts.ts).
                return ((this.#featureState.get('roster') as RosterItem[] | undefined) ?? ROSTER) as unknown as JsonValue;
            // A fetch of the whole roster: every success stores it anew, which
            // roster.tcl tells as `<Changed> -action clear` and chatlist.tcl
            // as `<Changed>`, the list to be read again.
            case 'roster.request':
                this.#later(() => {
                    this.#emit('roster', 'Changed', { acc, action: 'clear', jid: '' });
                    this.#emit('chatlist', 'Changed', { acc });
                }, 30);
                return null;
            case 'bookmarks.get':
                // As tacky answers it: the bare room, and its derived join state (bookmarks.tcl RoomState).
                return this.#chats
                    .filter((c) => c.groupchat)
                    .map((c) => ({
                        jid: c.jid.replace(/\?join$/, ''),
                        name: c.name ?? '',
                        nick: 'ann',
                        password: '',
                        autojoin: c.autojoin,
                        room_state: c.room_state || (c.autojoin ? 'joined' : 'idle'),
                        room_reason: c.room_reason ?? '',
                        groups: [...(c.groups ?? [])],
                        ...mockBookmarkExtras(c),
                    })) as JsonValue;
            case 'bookmarks.request':
                return null;

            case 'message.send': {
                // The root of the thread the send goes into, as libtacky names it on the row.
                const body = String(args.body ?? '');
                // XEP-0511 as libtacky attaches it: under `link_previews`
                // `always` the page's (mock/link-previews.ts), unless the
                // composer's preview was removed (`link_preview` false).
                const off = args.link_preview === false || args.link_preview === 0;
                const previews = !off && this.#settings.get('link_previews') === 'always' ? mockPreviewsFor(body) : [];
                // Over the stream's limit (XEP-0478, 256 KiB when the server
                // advertises none): libtacky writes nothing and fails the
                // row, its words naming both lengths (tacky-core `check_sent`).
                const bytes = new TextEncoder().encode(body).length + 200;
                if (bytes > MOCK_MAX_STANZA) {
                    this.#outgoing(
                        jid,
                        { type: 'text', body },
                        {
                            server_status: 'failed',
                            fail_reason: 'too-large',
                            error: `send: the element is ${bytes} bytes written, over the ${MOCK_MAX_STANZA} this stream's server accepts in one element`,
                        },
                        false,
                    );
                    return (this.#history[jid] ?? []).at(-1)?.timestamp ?? null;
                }
                this.#outgoing(jid, { type: 'text', body }, {
                    ...(previews.length ? { link_metadata: previews } : {}),
                    // The mentions as libtacky keeps them on the row.
                    ...(Array.isArray(args.mentions) && args.mentions.length ? { mentions: args.mentions as unknown as NonNullable<Message['mentions']> } : {}),
                    ...this.#threadOf(jid, args),
                    // A reply of ours says its body holds no quote (libtacky reply_fallback).
                    ...(args.reply_to_ts ? { reply_to_ts: Number(args.reply_to_ts), reply_fallback: true } : {}),
                    ...silentOf(args),
                    // XEP-0439 chips and buttons of ours (mock/quick-replies.ts).
                    ...quickOf(args),
                    // A disappearing-messages timer running (XEP-0466, mock/ephemeral.ts).
                    ...mockExpiry(this.#featureState, jid),
                });
                // The stored row's timestamp, as libtacky answers a send.
                return (this.#history[jid] ?? []).at(-1)?.timestamp ?? null;
            }

            /*
             * A slot, and whether to encrypt into it -- the browser's own
             * upload path (see `state/uploads.ts`).
             *
             * What this mock cannot stand in for is the PUT: it is a backend
             * stand-in, and the upload host is not the backend. `make dev`
             * answers `/mock-upload/` from the Vite server for exactly that
             * reason; against anything else an attach here fails where a real
             * one would, which is at the network.
             */
            // libtacky's `linkmeta preview` (XEP-0511): a page the mock knows,
            // else what libtacky answers for one it could not read. Never a fetch.
            case 'linkmeta.preview': {
                if (this.#settings.get('link_previews') !== 'always') throw new Error('link previews are off');
                const meta = MOCK_LINK_PREVIEWS[String(args.url ?? '')];
                if (!meta) throw new Error('no preview');
                return meta as unknown as JsonValue;
            }

            case 'message.upload_encrypt':
                return this.#omemoOn(jid);
            case 'message.upload_slot': {
                if (this.slotFailure) throw new Error(this.slotFailure);
                const name = String(args.name ?? 'file');
                const slot = {
                    // Absolute both, as a service's are: the page PUTs to a
                    // whole address alone, and an attachment url is fetched by
                    // the same rule a wire one is.
                    put_url: `${origin()}/mock-upload/${encodeURIComponent(name)}`,
                    get_url: `${origin()}/mock-upload/${encodeURIComponent(name)}`,
                    headers: ['Authorization', 'Bearer mock'],
                    max_file_size: 10 * 1024 * 1024,
                    encrypt: this.#omemoOn(jid),
                    // As libtacky asks the slot: a sealed chat's file as
                    // application/octet-stream (the mock keeps the name in its url).
                    content_type: this.#omemoOn(jid) ? 'application/octet-stream' : String(args.mime ?? ''),
                } as unknown as JsonValue;
                return this.slotWait ? this.slotWait.then(() => slot) : slot;
            }
            case 'message.send_file':
                if (args.path && !args.url) {
                    // The backend's row for a file handed over as a path
                    // (JINGLE-FT.md §3.2): inserted at once, `uploading`,
                    // its attachment naming the path. Then, with nobody to
                    // send it to straight, the upload the browser must make.
                    const path = String(args.path);
                    // A file of no bytes is refused before any row, as libtacky does.
                    if (this.#xfer.get(path)?.length === 0) throw new Error(`send_file: the file is empty: ${path.split('/').pop()}`);
                    this.#outgoing(
                        jid,
                        share({
                            url: '',
                            path,
                            name: String(args.name ?? 'file'),
                            size: Number(args.size ?? 0),
                            mime: String(args.mime ?? ''),
                            thumb: String(args.thumb ?? ''),
                            thumb_width: Number(args['thumb-width'] ?? 0),
                            thumb_height: Number(args['thumb-height'] ?? 0),
                            ...noteOf(args),
                        }),
                        { server_status: 'uploading', ...silentOf(args), ...this.#threadOf(jid, args) },
                        !this.hostUploads,
                    );
                    const row = (this.#history[jid] ?? []).at(-1)!;
                    captioned(row, args);
                    // A backend that uploads by itself does, from the path
                    // (`StartUpload`); the browser's asks the page to.
                    if (this.hostUploads) this.#hostUpload(jid, row);
                    else this.#emit('message', 'UploadNeeded', { acc, chat: jid, timestamp: row.timestamp, path });
                    // The stored row's timestamp, as libtacky answers it.
                    return row.timestamp;
                }
                // The thumbnail comes back on the row exactly as the backend
                // returns it: `attachment_dict` builds a `data:` URI and a
                // client renders that, never the `cid:` it arrived as.
                //
                // In taco's two steps, as `send_file -url` makes them: the
                // row stored `uploading` with its url still empty and
                // `<New>`, then at once `OnUploaded` puts the url on it
                // (`<Edited>`, the whole row) and marks it `pending`.
                {
                    const url = String(args.url ?? '');
                    this.#outgoing(
                        jid,
                        share({
                            url: '',
                            // A file put up ahead (`upload_file`) goes with the path it was read from, as the row keeps it.
                            ...(args.path ? { path: String(args.path) } : {}),
                            name: String(args.name ?? 'file'),
                            size: Number(args.size ?? 0),
                            mime: String(args.mime ?? ''),
                            thumb: String(args.thumb ?? ''),
                            thumb_width: Number(args['thumb-width'] ?? 0),
                            thumb_height: Number(args['thumb-height'] ?? 0),
                            ...noteOf(args),
                        }),
                        { server_status: 'uploading', ...silentOf(args), ...this.#threadOf(jid, args) },
                        false,
                    );
                    const row = (this.#history[jid] ?? []).at(-1)!;
                    const att = row.content?.attachments?.[0];
                    if (att) att.url = url;
                    captioned(row, args);
                    row.server_status = 'pending';
                    this.#emit('message', 'Edited', { acc, jid, timestamp: row.timestamp, message: row as unknown as JsonValue });
                    this.#emit('message', 'Status', { acc, jid, timestamp: row.timestamp, server_status: 'pending' });
                    this.#confirmLater(jid, row);
                    return row.timestamp;
                }
            case 'message.send_album': {
                // One row with every file, the caption as its words, as
                // taco's send_album stores an album once its files are up
                // (a path is taken to be up at once: the mock has no server).
                // A backend that uploads by itself stores it at once instead,
                // `uploading`, each file naming its path and no url yet, and
                // its upload reports on the row's id (`AlbumNext`).
                const files = (Array.isArray(args.files) ? args.files : []) as Array<Record<string, JsonValue>>;
                if (files.length < 2) throw new Error('send_album: an album is two files or more');
                const byPath = this.hostUploads && files.some((f) => !!f.path && !f.url);
                const reply = { ...(args.reply_to_ts ? { reply_to_ts: Number(args.reply_to_ts), reply_fallback: true } : {}), ...this.#threadOf(jid, args) };
                const captionTs = String(args.caption ?? '').trim() ? { caption_ts: nowUs() + 1 } : {};
                const attachments = files.map((f) => {
                    const name = String(f.name ?? f.path ?? 'file');
                    const mime = String(f.mime ?? '');
                    return attachment({
                        url: String(f.url ?? '') || (byPath ? '' : `${origin()}/mock-upload/${encodeURIComponent(name)}`),
                        path: String(f.path ?? ''),
                        name,
                        size: Number(f.size ?? 0),
                        mime,
                        type: mime.startsWith('image/') ? 'image' : 'file',
                        thumb: String(f.thumb ?? ''),
                        thumb_width: Number(f['thumb-width'] ?? 0),
                        thumb_height: Number(f['thumb-height'] ?? 0),
                    });
                });
                if (byPath) {
                    this.#outgoing(jid, { type: 'media', caption: String(args.caption ?? ''), attachments }, { server_status: 'uploading', ...reply, ...captionTs, ...silentOf(args) }, false);
                    this.#hostUpload(jid, (this.#history[jid] ?? []).at(-1)!);
                    return (this.#history[jid] ?? []).at(-1)!.timestamp;
                }
                this.#outgoing(jid, { type: 'media', caption: String(args.caption ?? ''), attachments }, { ...reply, ...captionTs, ...silentOf(args) });
                return (this.#history[jid] ?? []).at(-1)!.timestamp;
            }
            /*
             * Direct transfers (JINGLE-FT.md). The mock has no peer to send
             * a file to, so nothing here ever goes direct: `p2p_target` names
             * no device and a send with a path is answered as the backend's
             * own upload fallback would be, by asking the page to upload.
             * The three `file` notifies answer with the `file <Update>` the
             * real module would emit, so the offer card can be driven.
             */
            // `message.p2p_target` is a handler (below the class), so a test
            // can name a device to send to.
            case 'message.uploaded': {
                // The row `send_file` with a path made, now with its url: the
                // real backend's `OnUploaded`, re-sent whole.
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                const att = row?.content?.attachments?.[0];
                if (row && att && !args.url) {
                    // No address: the upload failed (libtacky's FailUpload).
                    row.server_status = 'failed';
                    row.fail_reason = 'upload';
                    this.#emit('message', 'Status', { acc, jid, timestamp: row.timestamp, server_status: 'failed', fail_reason: 'upload' });
                } else if (row && att) {
                    att.url = String(args.url ?? '');
                    // What went up is what the message says of it (libtacky 1.5.0).
                    if (args.size) att.size = Number(args.size);
                    row.server_status = 'pending';
                    this.#emit('message', 'Edited', { acc, jid, timestamp: row.timestamp, message: row as unknown as JsonValue });
                }
                return null;
            }
            case 'message.retry_upload': {
                // The backend's own retry, from the path on the row: the
                // page's own uploads are retried by the chat handler.
                if (!this.hostUploads) return UNIMPLEMENTED;
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                const att = row?.content?.attachments?.[0];
                if (!row || !att?.path || row.server_status !== 'failed') return null;
                row.server_status = 'uploading';
                this.#emit('message', 'Status', { acc, jid, timestamp: row.timestamp, server_status: 'uploading' });
                this.#hostUpload(jid, row);
                return null;
            }
            /*
             * Our failed file sent to the contact's device instead (the
             * answer to a failed `<Status>` with `direct` 1), refused in
             * message.tcl's words for anything else. The mock's contacts have
             * no device to take it unless a test names one
             * (`message.p2p_target`).
             */
            case 'message.send_direct': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                if (!row || !row.is_outgoing || row.server_status !== 'failed' || row.content?.type !== 'media') {
                    throw new Error(`send_direct: no failed file at ${String(args.timestamp ?? '')}`);
                }
                const atts = row.content.attachments ?? [];
                if (atts.length !== 1) throw new Error('send_direct: an album goes by upload only');
                const path = atts[0]!.path ?? '';
                if (!path || !this.#xfer.has(path)) throw new Error('send_direct: the file is not on this device');
                const target = this.#directTarget(jid, this.#xfer.get(path)!.length);
                if (!target) throw new Error(`send_direct: offline, no device of ${bare(jid)} is online`);
                this.#sendDirect(jid, row, target);
                return row.timestamp;
            }
            case 'file.export': {
                // Save as: our own file copied from its path; anything else
                // must be on disk, which no fetched file of the mock is.
                const to = String(args.to ?? '');
                if (!to) throw new Error('file export: -to is required');
                const bytes = this.#xfer.get(String(args.path ?? ''));
                if (!bytes) throw new Error('file is not on disk');
                this.#xfer.set(to, bytes.slice());
                return 'ok';
            }
            case 'message.pending_uploads': {
                // Our rows still only on this device, with their paths.
                const out: Array<Record<string, JsonValue>> = [];
                for (const [chat, rows] of Object.entries(this.#history)) {
                    for (const row of rows) {
                        const path = row.content?.attachments?.[0]?.path ?? '';
                        if (!row.is_outgoing || !path) continue;
                        if (row.server_status !== 'uploading' && row.server_status !== 'failed') continue;
                        out.push({ chat, timestamp: row.timestamp, path, server_status: row.server_status });
                    }
                }
                out.sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
                return out;
            }
            // The account's kept thumbnails, as libtacky keeps them per
            // account under the source's url.
            case 'file.set_thumbnail':
                this.#thumbs.set(`${acc}\n${String(args.url ?? '')}`, {
                    data: String(args.data ?? ''),
                    mime: String(args.mime ?? 'image/jpeg'),
                    width: Number(args.width ?? 0),
                    height: Number(args.height ?? 0),
                });
                return null;
            // As libtacky up to rc4 answers it: `set_thumbnail`'s `data` was
            // kept undecoded (its wire has no `base64` hint for it), so the
            // base64 text is what goes out base64'd once more.
            case 'file.get_thumbnail': {
                const kept = this.#thumbs.get(`${acc}\n${String(args.url ?? '')}`);
                return kept ? { ...kept, data: btoa(kept.data) } : { data: '', mime: '', width: 0, height: 0 };
            }
            case 'file.uncache':
                this.#thumbs.delete(`${acc}\n${String(args.url ?? '')}`);
                return null;
            // Our own file, read or written out where it was sent from
            // (`file read -path`, `file export -path`): the outbox here.
            // Any other is the feature handlers' (a secret chat's file).
            case 'file.read': {
                const own = this.#xfer.get(String(args.path ?? ''));
                return own ? toBase64(own) : UNIMPLEMENTED;
            }
            case 'file.export': {
                const own = this.#xfer.get(String(args.path ?? ''));
                if (!own) return UNIMPLEMENTED;
                this.#xfer.set(String(args.to ?? ''), own.slice());
                return '';
            }
            case 'file.describe': {
                // Only what a path asks: whether the file is still there.
                const path = String(args.path ?? '');
                const there = path !== '' && this.#xfer.has(path);
                return { hash: '', downloaded: there, localpath: there ? path : '', encrypted: false, verified: there };
            }
            case 'file.accept':
                this.#emit('file', 'Update', {
                    acc,
                    id: Number(args.id ?? 0),
                    message: Number(args.id ?? 0),
                    direction: 'download',
                    state: 'active',
                    loaded: 0,
                    total: 0,
                    transport: 'p2p',
                    peer: '',
                });
                return null;
            case 'file.decline':
            case 'file.cancel':
                // A file `upload_file` is putting up: stopped, its answer `cancelled`.
                if (method === 'cancel' && this.#stages.has(Number(args.id ?? 0))) {
                    this.cancelledIds.push(Number(args.id));
                    this.#stages.get(Number(args.id))!('cancelled');
                    return null;
                }
                this.#emit('file', 'Update', {
                    acc,
                    id: Number(args.id ?? 0),
                    message: Number(args.id ?? 0),
                    direction: 'download',
                    state: 'idle',
                    loaded: 0,
                    total: 0,
                    transport: 'p2p',
                    peer: '',
                });
                return null;
            case 'message.own_read': {
                // The mock keeps no read point but mock/big-room.ts's: 0 says
                // none, and the page places its "New messages" divider by the
                // unread count.
                const chat = this.#chats.find((c) => c.jid === jid);
                // The oldest row a correction made unread again, where the chat opens.
                const again = (this.#history[jid] ?? []).filter((m) => m.unread_again).sort((a, b) => a.timestamp - b.timestamp)[0];
                // `count: 0` (libtacky 1.3.0-rc4): no tally; the row unread again is said all the same.
                const counted = args.count === 0 || args.count === false ? {} : { unread: chat?.unread ?? 0 };
                return { timestamp: MOCK_READ_POINTS.get(jid) ?? 0, ...counted, ...(again ? { unread_again_id: rowId(again), unread_again_ts: again.timestamp } : {}) } as JsonValue;
            }
            case 'message.mark_own_read': {
                // One thread read (a room's threads view): mock/room-threads.ts.
                if (args.thread !== undefined || args.general) return UNIMPLEMENTED;
                const chat = this.#chats.find((c) => c.jid === jid);
                // A row unread again is read by being named: its mark goes
                // and the row is told again; the others stay.
                const named = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                if (named?.unread_again) {
                    delete named.unread_again;
                    if (chat) chat.unread_again = Math.max(0, (chat.unread_again ?? 0) - 1);
                    this.#emit('message', 'Edited', { acc, jid, timestamp: named.timestamp, message: named as unknown as JsonValue });
                }
                if (chat) {
                    const again = chat.unread_again ?? 0;
                    chat.unread = again;
                    chat.unread_mentions = (this.#history[jid] ?? []).filter((m) => m.unread_again === 'mention').length;
                    // Read here, the user's own unread mark goes with it (chatlist mark_unread).
                    delete chat.marked_unread;
                    this.#emit('chatlist', 'Item', { acc, item: chat as unknown as JsonValue });
                }
                // The watermark moved (AdvanceOwnRead), or a row read again was
                // (ReadAgain): `<OwnRead>`, and a notice of the chat's can go.
                if (Number(args.timestamp) > 0) this.#emit('message', 'OwnRead', { acc, jid, timestamp: Number(args.timestamp) });
                return null;
            }
            case 'message.retract': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                if (row && !row.retracted) {
                    // What it said stays as its history: a message is never deleted.
                    keepRevision(this.#featureState, jid, row, 'retract', '');
                    row.retracted = true;
                    row.content = undefined; // the row carries no payload, its revisions do
                    this.#emit('message', 'Retracted', { acc, jid, timestamp: row.timestamp });
                    // The real backend re-emits the chat's row when its
                    // newest message changes, and only then.
                    const chat = this.#chats.find((c) => c.jid === jid);
                    if (chat?.last_message?.timestamp === row.timestamp) {
                        chat.last_message = row;
                        this.#emit('chatlist', 'Item', { acc, item: chat as unknown as JsonValue });
                    }
                }
                return null;
            }

            // muc.isJoined, myNick, getSubject and occupants: mock/rooms.ts.

            case 'avatar.visible':
            case 'avatar.refresh': {
                // tacky answers a mark from its cache with an <Update>, and so
                // does this; a JID with no picture gets no event at all.
                const av = AVATARS[jid];
                if (av) this.#later(() => this.#emit('avatar', 'Update', { acc, jid, hash: av.hash }), 30);
                return null;
            }
            case 'avatar.data':
                return Object.values(AVATARS).find((a) => a.hash === args.hash)?.data ?? '';
            case 'color.batch': {
                // tacky's XEP-0392 colours, stood in for: a colour per text,
                // stable across runs, so the layout under a tinted disc can
                // be looked at. Not the XEP's hash or HSLuv -- those are
                // tacky's alone (another-tacky/lib/taco/modules/color.tcl).
                const out: Record<string, string> = {};
                for (const key of ['jids', 'nicks'] as const) {
                    for (const text of (args[key] as string[] | undefined) ?? []) out[text] = mockColor(text);
                }
                return out;
            }
            case 'nick.get':
                // What `nick set` stored (mock/accounts.ts) or `nick fetch`
                // cached (mock/profile.ts), else the node for our own and
                // nothing for anyone else's (not fetched yet).
                return (this.#featureState.get(`nick:${jid}`) as string | undefined) ?? (jid === acc ? (jid.split('@')[0] ?? jid) : '');
            case 'setting.get':
                // An account's own setting (`-acc`, libtacky's account scope) apart from the installation's.
                return this.#settings.get(settingKey(args)) ?? '';
            case 'setting.get_many':
                // An account's own values with `-acc`, as `get` reads them.
                return Object.fromEntries(((args.keys as string[] | undefined) ?? []).map((k) => [k, this.#settings.get(settingKey({ acc: args.acc, key: k })) ?? '']));
            case 'setting.list': {
                // The installation's keys, or with `-acc` that account's (setting.tcl `list`).
                const prefix = args.acc ? `${String(args.acc)}\u001f` : '';
                return [...this.#settings.keys()].filter((k) => (prefix ? k.startsWith(prefix) : !k.includes('\u001f'))).map((k) => k.slice(prefix.length));
            }
            case 'setting.set':
                this.#settings.set(settingKey(args), String(args.value ?? ''));
                // tacky's history switch: off keeps nothing and erases what was kept.
                if (args.key === 'preserve_history') {
                    const off = String(args.value ?? '') === '0';
                    this.#featureState.set('history-off', off);
                    if (off) {
                        this.#featureState.delete('revisions');
                        for (const rows of Object.values(this.#history)) for (const m of rows) delete m.has_history;
                    }
                }
                this.#emit('setting', 'Changed', { ...(args.acc ? { acc: String(args.acc) } : {}), key: settingName(args.key), value: String(args.value ?? '') });
                // The at-rest walk (file.tcl's Sweep, file <Sweep>): each
                // account's cached OMEMO files decrypted
                // in place, or sealed again, in a few steps.
                if (args.key === 'keep_attachments_decrypted') {
                    const mode = String(args.value ?? '') === '1' ? 'unseal' : 'seal';
                    for (const a of [...this.#enabled]) {
                        for (let done = 1; done <= 4; done++) this.#later(() => this.#emit('file', 'Sweep', { acc: a, mode, done, total: 4 }), 250 * done);
                    }
                }
                return null;

            case 'omemo.set_enabled': {
                const on = args.value === true || args.value === 1 || args.value === '1';
                if (this.#isRoom(jid)) {
                    // tacky's own refusal: a room that cannot use OMEMO is not switched on.
                    if (on && mockGatewayRoom(bare(jid))) throw new Error('OMEMO ROOM_NOT_ELIGIBLE gateway');
                    if (on && !this.#roomEligible(jid)) throw new Error('room not eligible: not_members_only');
                    this.#omemo.set(bare(jid), on);
                    this.#emit('omemo', 'Enabled', { acc, jid: bare(jid), value: this.#omemoOn(jid) });
                    this.#emit('omemo', 'RoomStatus', { acc, jid: bare(jid), status: this.#roomStatus(acc, jid) });
                    return on;
                }
                this.#omemo.set(jid, on);
                this.#emit('omemo', 'Enabled', { acc, jid, value: on });
                this.#emit('omemo', 'ChatState', { acc, jid, state: this.#omemoState(jid) });
                return on;
            }
            case 'omemo.room_status':
                if (!this.#isRoom(jid)) throw new Error(`not a room: ${jid}`);
                return this.#roomStatus(acc, jid);
            case 'omemo.is_enabled':
                return this.#omemoOn(jid);
            // XEP-0085 out: tacky writes it to the wire and answers nothing of note.
            case 'message.chat_state':
                return null;
            // XEP-0319 out: tacky keeps it for our next presence.
            case 'presence.set_idle':
                return '';
            case 'omemo.chat_state':
                return this.#omemoState(jid);
            case 'omemo.prepare_chat':
                return null;

            // The host's network changed: a session waiting to retry dials
            // now (the mock's one such is at `down.example`, which fails
            // again), a connected one is probed and stays.
            case 'conn.network_changed':
                for (const a of this.#enabled) {
                    if ((args.acc === undefined || args.acc === a) && this.#featureState.has(`connError:${a}`)) this.#connectLater(a, 300);
                }
                return null;
            // XEP-0352's active or inactive, remembered for the accounts
            // built later as libtacky remembers it; the mock's server sends
            // the same whichever it is.
            case 'conn.set_active':
                this.#featureState.set('csi-active', wireBool(args.active));
                return null;
            case 'conn.pull':
                // The last connection failure, re-emitted when there was one.
                if (String(args.event ?? '').replace(/[<>]/g, '') === 'ConnError') {
                    const message = this.#featureState.get(`connError:${acc}`);
                    if (typeof message === 'string') this.#emit('conn', 'ConnError', { acc, message });
                    return null;
                }
                this.#emit('conn', 'State', {
                    acc,
                    // An anonymous account says where its sign-in is (refused, or not yet in).
                    state: (this.#featureState.get(`conn:${acc}`) as string | undefined) ?? (this.#enabled.has(acc) ? 'connected' : 'disconnected'),
                });
                return null;

            case 'audio.enumerate_devices':
                return {
                    capture: [{ id: 'default', name: 'Default microphone', default: true }],
                    playback: [{ id: 'default', name: 'Default output', default: true }],
                } as unknown as JsonValue;
            case 'audio.engine':
                // What the worker build answers: the page holds the peer
                // connection. Where there is none to hold, say native, so the
                // UI offers what would work.
                return hasWebRtc() ? 'remote' : 'native';
            case 'media.status':
                // The desktop shell's answer where the mock says native: the
                // webrtc backend open, as the About page shows it.
                return (
                    hasWebRtc()
                        ? { backend: 'remote', requested: 'remote', reason: '', fallback: false }
                        : { backend: 'webrtc', requested: 'auto', reason: '', fallback: false }
                ) as unknown as JsonValue;

            /*
             * Calls. The signalling half is scripted -- propose, ringing,
             * proceed, in the real order and vocabulary -- and the media half
             * is a second `RTCPeerConnection` in this same page that answers
             * the first one's offer and echoes its tracks back. So `make dev`
             * has a call that really connects, over loopback, in which you
             * hear yourself: the honest most a backend stand-in can do, and
             * enough to exercise every line of `state/calls.ts`.
             */
            // The calls the mock holds as calls.tcl `list` gives them: a
            // ring or a session in its state, nothing over. The rings of
            // `mock incomingCall` are not the mock's own and are not here.
            case 'calls.list':
                return [...this.#calls.values()]
                    .filter((c) => c.acc === acc)
                    .map((c) => ({
                        sid: c.sid,
                        peer: bare(c.peer),
                        direction: c.incoming ? 'incoming' : 'outgoing',
                        state: c.state ?? (c.incoming ? 'ringing' : 'proposed'),
                        peer_ringing: !!c.peerRinging,
                        group: '',
                        video_local: c.video || !!c.videoLocal,
                        video_remote: c.video,
                        held: false,
                        audio_muted: false,
                        video_muted: false,
                        peer_held: false,
                        peer_audio_muted: false,
                        peer_video_muted: false,
                        encryption: c.state === 'active' ? 'omemo' : 'none',
                        omemo_trust: c.state === 'active' ? 'undecided' : '',
                        gateway: '',
                        sas_committed: true,
                    })) as unknown as JsonValue;
            // What calls run on: the page's peer connection where there is
            // one to hold (no screen of the backend's: the page shares its
            // own), else the in-process webrtc backend of the desktop app,
            // which captures a screen.
            case 'calls.status': {
                if (!this.nativeCalls) return UNIMPLEMENTED;
                const native = !hasWebRtc();
                return {
                    media: this.#call('media', 'status', {}) as JsonValue,
                    backends: native ? { webrtc: 'open' } : { remote: 'open' },
                    screen: native,
                };
            }
            /*
             * The camera on or off (a Jingle <mute/> for the peer), and
             * `-source` what it sends. On an audio call of the in-process
             * backend, on adds a video content: the peer of the mock takes
             * it (`<Renegotiated>`), and our self-view comes up as a frame
             * stream, as the native engine's does (`<VideoPreview>`).
             */
            case 'calls.set_video': {
                const source = String(args.source ?? '');
                if (source !== '' && source !== 'camera' && source !== 'screen') throw new Error('set_video: -source must be camera or screen');
                if (source === 'screen' && hasWebRtc()) throw new Error('set_video: -source screen is for an in-process media backend; the host shares its own screen');
                const sid = String(args.sid ?? '');
                const call = this.#calls.get(sid);
                if (!call) return '';
                const on = wireBool(args.on);
                if (on && !hasWebRtc() && !call.videoLocal) {
                    call.videoLocal = true;
                    this.#later(() => {
                        if (!this.#calls.has(sid)) return;
                        this.#emit('calls', 'Renegotiated', { acc, sid, video_local: true, video_remote: call.video });
                        this.#emit('calls', 'VideoPreview', { acc, sid, direction: 'preview', name: `mock-self-${sid}` });
                    }, 300);
                }
                return '';
            }
            // XEP-0507's category on our video content: the screen, or the camera again.
            case 'calls.set_screen_share': {
                const sid = String(args.sid ?? '');
                // Where camera and screen go together (`mock twoVideos`): the screen on a line of its own.
                const both = `calls.both:${sid}`;
                if (this.#featureState.has(both)) {
                    const on = wireBool(args.enabled);
                    if (this.#featureState.get(both) === on) return '';
                    this.#featureState.set(both, on);
                    if (!on) this.#emit('calls', 'MediaRemoveScreen', { acc, sid });
                    this.#emit('calls', 'ScreenShare', { acc, sid, jid: acc, enabled: on });
                    if (on && hasWebRtc()) this.#emit('calls', 'MediaAddScreen', { acc, sid });
                    else if (on) this.#emit('calls', 'VideoPreview', { acc, sid, direction: 'preview', name: `mock-self-screen-${sid}`, source: 'screen' });
                    return '';
                }
                const call = this.#calls.get(sid);
                if (!call) throw new Error(`set_screen_share: no such call ${sid}`);
                if (!call.video && !call.videoLocal) throw new Error(`set_screen_share: call ${sid} has no video`);
                const on = wireBool(args.enabled);
                if (!!call.screen === on) return '';
                call.screen = on;
                this.#emit('calls', 'ScreenShare', { acc, sid, jid: acc, enabled: on });
                return '';
            }
            /*
             * The page's peer connection telling the backend what it sees
             * (the remote media backend): a received track, the audio
             * levels, its data channel. libtacky hands them to the pc's
             * owner; the mock's loopback peer needs none of them.
             */
            case 'calls.media_track':
                if (!args.track || (args.kind !== 'audio' && args.kind !== 'video')) throw new Error('media_track: -track and -kind audio|video required');
                return '';
            case 'calls.audio_level':
            case 'calls.data_state':
            case 'calls.data_message':
            case 'calls.data_low':
                return '';
            case 'calls.start': {
                const to = String(args.to ?? '');
                if (!to) throw new Error('start: -to required');
                // calls.tcl Blocked: ICE's UDP cannot go through the SOCKS5
                // tunnel of an account routed by a proxy, Tor or I2P, so the
                // call is refused before anyone is rung, in its words.
                if (this.#routes.has(acc)) throw new Error("start: calls are unavailable while the account's connections go through a proxy");
                const sid = `tk-mock-${++this.#callSeq}`;
                const video = args.video === 1 || args.video === '1' || args.video === true;
                this.#calls.set(sid, { sid, acc, peer: to, video, pc: null, state: 'proposed' });
                this.#emit('calls', 'Outgoing', { acc, sid, to, video });
                // Hung up before the peer's device rang: no <Ringing> for a call that is over.
                this.#later(() => this.#calls.has(sid) && this.#emit('calls', 'Ringing', { acc, sid }), 700);
                this.#later(() => {
                    if (!this.#calls.has(sid)) return;
                    this.#emit('calls', 'MediaOpen', { acc, sid, role: 'offer', video, ice_servers: [] });
                }, 1600);
                return sid;
            }
            case 'calls.accept': {
                const call = this.#calls.get(String(args.sid ?? ''));
                if (call) this.#later(() => this.#offerTo(call), 300);
                return null;
            }
            case 'calls.reject':
            case 'calls.hangup': {
                const sid = String(args.sid ?? '');
                const call = this.#calls.get(sid);
                if (!call) return null;
                this.#calls.delete(sid);
                if (call.pc) {
                    call.pc.close();
                    this.#emit('calls', 'MediaClose', { acc, sid });
                }
                // calls.tcl Finish's outcome: we declined it, or it was up and is over.
                this.#emit('calls', 'Ended', { acc, sid, outcome: method === 'reject' ? 'declined' : 'ended' });
                return null;
            }
            case 'calls.local_description': {
                const call = this.#calls.get(String(args.sid ?? ''));
                if (call) void this.#applyDescription(call, String(args.type ?? ''), String(args.sdp ?? ''));
                return null;
            }
            case 'calls.local_candidate': {
                const call = this.#calls.get(String(args.sid ?? ''));
                void call?.pc?.addIceCandidate({ candidate: String(args.candidate ?? ''), sdpMid: String(args.mid ?? '') }).catch(() => undefined);
                return null;
            }
            case 'calls.media_state': {
                const sid = String(args.sid ?? '');
                const call = this.#calls.get(sid);
                if (!call) return null;
                const state = String(args.state ?? '');
                if (state === 'connected') {
                    this.#verified(call);
                    this.#emit('calls', 'Active', { acc, sid, since: nowUs() });
                }
                if (state === 'failed') {
                    this.#calls.delete(sid);
                    call.pc?.close();
                    this.#emit('calls', 'Failed', { acc, sid, reason: 'media path failed (ICE/DTLS)' });
                    this.#emit('calls', 'MediaClose', { acc, sid });
                }
                return null;
            }
            case 'calls.media_failed': {
                const sid = String(args.sid ?? '');
                const call = this.#calls.get(sid);
                if (!call) return null;
                this.#calls.delete(sid);
                call.pc?.close();
                this.#emit('calls', 'Failed', { acc, sid, reason: String(args.reason ?? 'media failed') });
                this.#emit('calls', 'MediaClose', { acc, sid });
                return null;
            }

            default:
                return UNIMPLEMENTED;
        }
    }

    // -- the moving parts ----------------------------------------------

    /** A `close_main` waits for the calls to end (storage.tcl's CloseMainTimer). */
    #closeMainWaits = false;

    /** The main tier closed now, or, while a call is up or ringing, once none is. */
    #tryCloseMain(): JsonValue {
        if (this.#calls.size) {
            if (!this.#closeMainWaits) {
                this.#closeMainWaits = true;
                this.#closeMainCheck();
            }
            return { closed: false, pending: 'call' };
        }
        this.#closeMainWaits = false;
        this.#storageStatus = 'call';
        this.#emit('storage', 'Locked', { reason: 'main' });
        return { closed: true, pending: '' };
    }

    #closeMainCheck(): void {
        this.#later(() => {
            if (!this.#closeMainWaits) return;
            if (this.#storageStatus !== 'unlocked' || !this.#split) this.#closeMainWaits = false;
            else if (this.#calls.size) this.#closeMainCheck();
            else this.#tryCloseMain();
        }, 1000);
    }

    /**
     * A connect's end, `ms` on: the session up, as the mock's servers let
     * it be, but for two that do not. `selfsigned.example` shows a
     * certificate nothing vouches for (mock/certificates.ts): refused, told,
     * the connect failed as libtacky's fails. `down.example` never answers:
     * `conn <ConnError>`, which the session would retry by itself, and the
     * state stays `connecting`.
     */
    #connectLater(acc: string, ms: number): void {
        this.#later(() => {
            this.#featureState.delete(`connError:${acc}`);
            if (mockCertRefusesConnect(this.#context('account', { acc }), acc)) {
                this.#featureState.set(`conn:${acc}`, 'disconnected');
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return;
            }
            if (/(^|[@.])down\.example$/.test(acc)) {
                const message = 'timed out waiting for the server';
                this.#featureState.set(`conn:${acc}`, 'connecting');
                this.#featureState.set(`connError:${acc}`, message);
                this.#emit('conn', 'ConnError', { acc, message });
                return;
            }
            this.#featureState.delete(`conn:${acc}`);
            this.#emit('conn', 'State', { acc, state: 'connected' });
            // Signed in with a device link: the showing device's key, proven, verified (omemolink.tcl).
            if (this.#featureState.delete(`linked:${acc}`)) this.#later(() => mockLinkVerified(this.#context('omemo', { acc }), 'scanned'), 200);
        }, ms);
    }

    /**
     * The backend's own upload of a row's file (`file upload` under
     * `StartUpload`): `file <Update>`s keyed by the row's timestamp with
     * `-message 0`, as an HTTP transfer's are, then the row sent on
     * (`OnUploaded`) or failed (`markUploadFailed`, a `<Status>` with no
     * reason). A file gone from its path fails as the real one does,
     * `file not readable`.
     */
    /**
     * `message upload_file`: the backend's upload of a path for a send to
     * come, with `file <Update>` under the host's id, answered once it is up
     * with the url (and whether the chat encrypts); no row, nothing sent.
     */
    #uploadFile(args: Args, fileUpload?: boolean): Promise<JsonValue> {
        // `file upload` (`fileUpload` its -encrypt) answers the url alone.
        const plainFile = fileUpload !== undefined;
        if (!plainFile) this.stagedCalls.push(structuredClone(args) as Record<string, JsonValue>);
        const jid = String(args.chat ?? '');
        // `upload_file encrypt` (libtacky 1.4.1): a file that would go up in the clear is refused, nothing asked.
        if (!plainFile && wireBool(args.encrypt) && !this.#omemoOn(jid)) {
            return Promise.reject(new Error("upload_file: UPLOAD_CLEAR, the chat's file would go up in the clear; nothing was uploaded"));
        }
        const path = String(args.path ?? '');
        const id = Number(args.id ?? 0);
        const name = String(args.name ?? '') || path.split('/').pop() || 'file';
        const total = this.#xfer.get(path)?.length ?? 0;
        const encrypt = plainFile ? fileUpload : this.#omemoOn(jid);
        const update = (state: string, loaded: number, extra: Record<string, JsonValue> = {}) =>
            this.#emit('file', 'Update', {
                acc: ACCOUNT, id, direction: 'upload', state, loaded, total, url: '', localpath: path,
                encrypted: encrypt ? 1 : 0, error: '', verified: 0, transport: '', peer: '', message: 0, ...extra,
            });
        return new Promise((resolve, reject) => {
            if (!this.#xfer.has(path)) return reject(new Error('file not readable'));
            const fail = (why: string) => {
                this.#stages.delete(id);
                update(why === 'cancelled' ? 'idle' : 'failed', 0, why === 'cancelled' ? {} : { error: why });
                reject(new Error(why));
            };
            this.#stages.set(id, fail);
            update('active', 0);
            this.#later(() => {
                if (!this.#stages.has(id)) return;
                update('active', Math.floor(total / 2));
                const finish = () =>
                    this.#later(() => {
                        if (!this.#stages.has(id)) return;
                        if (this.stageFailure) return fail(this.stageFailure);
                        this.#stages.delete(id);
                        // The url as `#hostUpload` makes it, in the clear whatever
                        // `encrypt` says: the mock has no cipher, only the flag.
                        const url = `${origin()}/mock-upload/${encodeURIComponent(name)}`;
                        update('done', total, { url });
                        resolve(plainFile ? url : ({ url, hash: '', encrypt } as unknown as JsonValue));
                    }, this.stageMs / 2);
                if (this.stageHold) this.#heldStages.push(finish);
                else finish();
            }, this.stageMs / 2);
        });
    }

    #hostUpload(jid: string, row: Message): void {
        const atts = row.content?.attachments ?? [];
        if (atts.length > 1) return this.#hostAlbum(jid, row);
        const att = atts[0];
        if (!att) return;
        const ts = row.timestamp;
        const total = atts.reduce((n, a) => n + a.size, 0);
        const update = (state: string, extra: Record<string, JsonValue> = {}) =>
            this.#emit('file', 'Update', {
                acc: ACCOUNT,
                id: ts,
                direction: 'upload',
                state,
                loaded: 0,
                total,
                url: '',
                localpath: att.path,
                encrypted: 0,
                error: '',
                verified: 0,
                transport: 'http',
                peer: '',
                message: 0,
                ...extra,
            });
        this.#later(() => {
            if (atts.some((a) => !a.url && !this.#xfer.has(a.path))) {
                update('failed', { error: 'file not readable' });
                this.#uploadFailed(jid, row, 'file not readable', {});
                return;
            }
            update('active');
            if (this.uploadHold) {
                this.#later(() => update('active', { loaded: Math.ceil(total * 0.09) }));
                return;
            }
            this.#later(() => {
                // Saved messages' file on a server with no personal storage: libtacky 1.3.0-rc8
                // asks the storage for it and fails the row (issue #192).
                const why = this.uploadFailure || (mockSelfChat(ACCOUNT, jid) && mockNoPersonalStorage(this.#context('file', {})) ? NO_PERSONAL_STORAGE : '');
                if (why) {
                    update('failed', { error: why });
                    // A single file still here can go to the contact's device instead (libtacky
                    // OnUploadDone): by itself under file_direct_fallback, the default, else asked.
                    const size = atts.length === 1 ? (this.#xfer.get(att.path)?.length ?? -1) : -1;
                    const target = size >= 0 ? this.#directTarget(jid, size) : null;
                    if (target && this.#settings.get('file_direct_fallback') !== '0') {
                        this.#sendDirect(jid, row, target);
                        return;
                    }
                    this.#uploadFailed(jid, row, why, size >= 0 && target !== null ? { direct: target ? 1 : 0 } : {});
                    return;
                }
                for (const a of atts) if (!a.url) a.url = `${origin()}/mock-upload/${encodeURIComponent(a.name)}`;
                update('done', { url: att.url, loaded: total });
                row.server_status = 'pending';
                this.#emit('message', 'Edited', { acc: ACCOUNT, jid, timestamp: ts, message: row as unknown as JsonValue });
                this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp: ts, server_status: 'pending' });
                this.#later(() => {
                    row.server_status = '';
                    this.#emit('message', 'Confirmed', {
                        acc: ACCOUNT,
                        jid,
                        timestamp: ts,
                        newtimestamp: ts,
                        server_status: '',
                    });
                }, 50);
            }, 30);
        });
    }

    /**
     * Who of the chat's contact could take a file straight (libtacky
     * DirectOffer): the device `message.p2p_target` names, '' for a contact
     * none of whose devices can now, null where nobody is asked -- a room,
     * oneself, a gateway's user, someone not in the roster.
     */
    #directTarget(jid: string, size: number): string | null {
        if (this.#isRoom(jid) || bare(jid) === ACCOUNT || /@(telegram|matrix)\.another\.im$/.test(jid)) return null;
        if (this.#chats.find((c) => c.jid === jid)?.source !== 'roster') return null;
        const named = findMockHandler('message.p2p_target')?.({ acc: ACCOUNT, chat: jid, size }, this.#context('message', { chat: jid }));
        return typeof named === 'string' ? named : '';
    }

    /**
     * An album the backend uploads, as libtacky's AlbumNext does: one file
     * after the other under the row's id, each `file <Update>` naming its
     * file (`localpath`) and that file's own numbers, its url on its
     * attachment (`message <Edited>`) once it is up, the row pending when
     * the last is. `uploadHold` holds the first at 9%, `albumHold` the
     * second half way; `albumStepMs` is how long each file takes.
     */
    #hostAlbum(jid: string, row: Message): void {
        const atts = row.content?.attachments ?? [];
        const ts = row.timestamp;
        const update = (a: Attachment, state: string, extra: Record<string, JsonValue> = {}) =>
            this.#emit('file', 'Update', {
                acc: ACCOUNT, id: ts, direction: 'upload', state, loaded: 0, total: a.size, url: '', localpath: a.path,
                encrypted: 0, error: '', verified: 0, transport: 'http', peer: '', message: 0, ...extra,
            });
        const next = () => {
            if (row.server_status !== 'uploading') return;
            const a = atts.find((x) => !x.url);
            if (!a) {
                row.server_status = 'pending';
                this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp: ts, server_status: 'pending' });
                this.#later(() => {
                    row.server_status = '';
                    this.#emit('message', 'Confirmed', { acc: ACCOUNT, jid, timestamp: ts, newtimestamp: ts, server_status: '' });
                }, 50);
                return;
            }
            if (!this.#xfer.has(a.path)) {
                update(a, 'failed', { error: 'file not readable' });
                this.#uploadFailed(jid, row, 'file not readable', {});
                return;
            }
            update(a, 'active');
            if (this.uploadHold) {
                this.#later(() => update(a, 'active', { loaded: Math.ceil(a.size * 0.09) }));
                return;
            }
            this.#later(() => {
                if (row.server_status !== 'uploading') return;
                update(a, 'active', { loaded: Math.floor(a.size / 2) });
                if (this.albumHold && atts.indexOf(a) === 1) return;
                this.#later(() => {
                    if (row.server_status !== 'uploading') return;
                    if (this.uploadFailure) {
                        update(a, 'failed', { error: this.uploadFailure });
                        this.#uploadFailed(jid, row, this.uploadFailure, {});
                        return;
                    }
                    a.url = `${origin()}/mock-upload/${encodeURIComponent(a.name)}`;
                    update(a, 'done', { url: a.url, loaded: a.size });
                    this.#emit('message', 'Edited', { acc: ACCOUNT, jid, timestamp: ts, message: row as unknown as JsonValue });
                    next();
                }, this.albumStepMs / 2);
            }, this.albumStepMs / 2);
        };
        this.#later(next);
    }

    /** message.tcl FailUpload: the row failed, its `<Status>` with the upload's words and, where asked, `direct`. */
    #uploadFailed(jid: string, row: Message, why: string, direct: Record<string, JsonValue>): void {
        row.server_status = 'failed';
        row.fail_reason = 'upload';
        row.error = why;
        this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp: row.timestamp, server_status: 'failed', fail_reason: 'upload', error: why, ...direct });
    }

    /**
     * The row's file to the contact's device (JINGLE-FT.md): `uploading`
     * again, the transfer's `file <Update>`s under the row's stamp, then
     * the row sent as any direct file's is.
     */
    #sendDirect(jid: string, row: Message, peer: string): void {
        const ts = row.timestamp;
        const att = row.content?.attachments?.[0];
        const total = this.#xfer.get(att?.path ?? '')?.length ?? 0;
        row.server_status = 'uploading';
        row.fail_reason = '';
        this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp: ts, server_status: 'uploading', fail_reason: '' });
        this.#tailTold(jid, row);
        const update = (state: string, loaded: number) =>
            this.#emit('file', 'Update', {
                acc: ACCOUNT, id: ts, direction: 'upload', state, loaded, total, url: '', localpath: att?.path ?? '',
                encrypted: 0, error: '', verified: 0, transport: 'p2p', peer, message: 0,
            });
        this.#later(() => update('active', 0), 30);
        this.#later(() => {
            update('done', total);
            delete row.error;
            this.#confirmLater(jid, row);
        }, 60);
    }

    /** Accept an outgoing message the way the real one does: pending, then confirmed. */
    /** A send's XEP-0201 thread on its row, as libtacky stores it: the thread, its root's stamp where the root is here, the parent. */
    #threadOf(jid: string, args: Args): Partial<Message> {
        const thread = String(args.thread ?? '');
        if (!thread) return {};
        const root = (this.#history[jid] ?? []).find((m) => m.own_id === thread || m.origin_id === thread || m.server_id === thread);
        return {
            thread,
            ...(root ? { thread_root_ts: root.timestamp } : {}),
            ...(args.thread_parent ? { thread_parent: String(args.thread_parent) } : {}),
        };
    }

    #outgoing(jid: string, content: MessageContent, extra: Partial<Message> = {}, confirm = true): void {
        const as = this.#context('message', { acc: ACCOUNT, jid });
        const sealed = mockSeal(as, jid) ?? matrixSeal(as, jid);
        const timestamp = nowUs();
        const row: Message = {
            timestamp,
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            server_status: 'pending',
            own_id: stanzaId(),
            content,
            // Stored as it goes out: OMEMO in a chat that encrypts (Message.encryption).
            ...(sealed ?? (this.#encrypts(jid) ? { encryption: 'omemo', omemo_profiles: ['v2'] } : {})),
            ...extra,
        };
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, row, 0);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        // A row stored in a thread moves the chat's list of threads (`message threads`).
        if (row.thread) this.#emit('message', 'Threads', { acc: ACCOUNT, jid });
        // A row whose file is still going up is sent on by its upload.
        if (!confirm || sealed?.fail_reason) return;
        this.#confirmLater(jid, row);
    }

    /** A sent row's `<Confirmed>`, then the peer's `delivered`. */
    #confirmLater(jid: string, row: Message): void {
        // No network: the row stays pending until it is back.
        if (this.#offline) {
            this.#held.push(() => this.#confirmLater(jid, row));
            return;
        }
        const timestamp = row.timestamp;
        // The real progression, in the real vocabulary: the server confirming
        // it is a `<Confirmed>` carrying an *empty* `server_status` -- there is
        // no value meaning "sent" -- and what happens after that is the peer's
        // word, on `remote_status`, under `<Status>`.
        this.#later(() => {
            row.server_status = '';
            // A room's reflection brings the room's stanza-id with the
            // confirmation (libtacky 1.3.0-rc7): what a reply or a thread
            // names the row by from then on.
            if (this.#isRoom(jid) && !row.server_id) row.server_id = stanzaId();
            this.#emit('message', 'Confirmed', {
                acc: ACCOUNT,
                jid,
                timestamp,
                newtimestamp: timestamp,
                server_status: '',
                ...(row.server_id ? { server_id: row.server_id } : {}),
            });
            this.#tailTold(jid, row);
        }, 350);
        this.#later(() => {
            row.remote_status = 'delivered';
            this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp, remote_status: 'delivered' });
            this.#tailTold(jid, row);
        }, 1200);
    }

    /**
     * A change to the chat's newest row is a change to its list row:
     * chatlist.tcl re-emits the chat on the tail's <Status> and <Confirmed>
     * (OnTailChanged, OnTailConfirmed), so its tick follows the bubble's.
     */
    #tailTold(jid: string, row: Message): void {
        const chat = this.#chats.find((c) => bare(c.jid) === bare(jid));
        if (!chat || chat.last_message?.timestamp !== row.timestamp) return;
        chat.last_message = row;
        this.#emit('chatlist', 'Item', { acc: ACCOUNT, item: chat as unknown as JsonValue });
    }

    /** What came while the main tier was closed, kept sealed until it opens. */
    #sealed: Array<[string, Message]> = [];

    /** The main tier open again: what the call tier kept sealed filed into the history, as the next full client does. */
    #fileSealed(): void {
        for (const [jid, row] of this.#sealed.splice(0)) {
            (this.#history[jid] ??= []).push(row);
            this.#touch(jid, row, 1);
            this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        }
    }

    /** One scripted inbound message, so the unread path is exercised on its own. */
    #incoming(): void {
        const jid = 'pavel@another.im';
        const timestamp = nowUs();
        const row: Message = {
            timestamp,
            is_outgoing: false,
            nick: 'Pavel',
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            encryption: 'omemo',
            omemo_profiles: ['v2'],
            // A `text` content and nothing else: `messagestore` sends the
            // keys its shape has, so a mock that filled in an empty
            // `attachments` would be answering a question the real backend
            // leaves unanswered -- which is how `content.attachments.map`
            // came to throw in a browser and nowhere else.
            content: { type: 'text', body: 'The storage crate, mostly -- rusqlite is unconditional.' },
        };
        // The main tier closed (close_main): the call tier keeps it sealed
        // and says who wrote, never what (`notify <Sealed>`); it is filed
        // into the history when the main tier opens again.
        if (this.#storageStatus === 'call') {
            this.#sealed.push([jid, row]);
            this.#emit('notify', 'Sealed', { acc: ACCOUNT, chat: jid, id: stanzaId(), kind: 'chat', nick: 'Pavel', encrypted: true, silent: false, server_id: '', timestamp });
            return;
        }
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, row, 1);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        // libtacky raises no alert for a chat being looked at (`chats show`).
        if (!mockLooking(this.#featureState, ACCOUNT, jid)) {
            this.#emit('notify', 'Notify', { acc: ACCOUNT, jid, timestamp, nick: 'Pavel', unread: 1, mention: false });
        }
    }

    // -- the loopback peer ---------------------------------------------

    /** Someone rings us: the card has to be answered or declined. */
    #incomingCall(): void {
        const sid = `tk-mock-${++this.#callSeq}`;
        const peer = 'pavel@another.im';
        this.#calls.set(sid, { sid, acc: ACCOUNT, peer, video: false, pc: null, incoming: true, state: 'ringing' });
        this.#emit('calls', 'Incoming', { acc: ACCOUNT, sid, from: peer, video: false });
    }

    /** We accepted: the far side's offer arrives, and the page has to answer it. */
    /** The verdict a real backend gives once it has opened the peer's sealed fingerprint. */
    #verified(call: MockCall) {
        this.#emit('calls', 'Encryption', {
            acc: call.acc,
            sid: call.sid,
            encryption: 'omemo',
            device: 4242,
            fingerprint: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0',
            trust: 'undecided',
        });
        this.#emit('calls', 'Security', mockSecurity(call.acc, call.sid));
    }

    async #offerTo(call: MockCall): Promise<void> {
        if (!this.#calls.has(call.sid)) return;
        const { acc, sid } = call;
        this.#emit('calls', 'MediaOpen', { acc, sid, role: 'answer', video: call.video, ice_servers: [] });
        if (!hasWebRtc()) {
            // No media in this runtime; the call stays where it is.
            return;
        }
        const pc = this.#loopbackPc(call);
        pc.addTransceiver('audio', { direction: 'sendrecv' });
        if (call.video) pc.addTransceiver('video', { direction: 'sendrecv' });
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.#emit('calls', 'MediaRemote', { acc, sid, type: 'offer', sdp: pc.localDescription?.sdp ?? '' });
    }

    /** The page's description: answer an offer, or take an answer. */
    async #applyDescription(call: MockCall, type: string, sdp: string): Promise<void> {
        const { acc, sid } = call;
        if (!hasWebRtc()) {
            // Nothing can connect here, so pretend the peer did.
            this.#later(() => {
                this.#verified(call);
                this.#emit('calls', 'Active', { acc, sid, since: nowUs() });
            }, 300);
            return;
        }
        try {
            const pc = call.pc ?? this.#loopbackPc(call);
            await pc.setRemoteDescription({ type: type as RTCSdpType, sdp });
            if (type !== 'offer') {
                call.negotiated = true;
                return;
            }
            // An offer once the session is up is the page adding (or taking
            // away) video: answered, and `<Renegotiated>` says what the call
            // carries now, the loopback peer sending back what it gets.
            const again = !!call.negotiated;
            // Echo: whatever arrives on a transceiver goes back out on it.
            for (const t of pc.getTransceivers()) {
                t.direction = 'sendrecv';
                if (t.receiver.track) void t.sender.replaceTrack(t.receiver.track);
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            this.#emit('calls', 'MediaRemote', { acc, sid, type: 'answer', sdp: pc.localDescription?.sdp ?? '' });
            call.negotiated = true;
            if (again) {
                // A screen on a line of its own counts for nothing here.
                const video = sdp.split(/^(?=m=)/m).some((m) => /^m=video [1-9]/.test(m) && !/^a=msid:\S+ screen\s*$/m.test(m));
                call.videoLocal = video;
                this.#emit('calls', 'Renegotiated', { acc, sid, video_local: video, video_remote: video });
            }
        } catch (err) {
            console.warn('mock backend: loopback peer failed', err);
            this.#calls.delete(sid);
            this.#emit('calls', 'Failed', { acc, sid, reason: 'loopback peer failed' });
            this.#emit('calls', 'MediaClose', { acc, sid });
        }
    }

    #loopbackPc(call: MockCall): RTCPeerConnection {
        const pc = new RTCPeerConnection();
        call.pc = pc;
        pc.onicecandidate = (e) => {
            if (!e.candidate?.candidate) return;
            this.#emit('calls', 'MediaCandidate', {
                acc: call.acc,
                sid: call.sid,
                mid: e.candidate.sdpMid ?? '',
                candidate: e.candidate.candidate,
            });
        };
        pc.ontrack = (e) => {
            // A track arriving after the answer went out is sent back too.
            const t = pc.getTransceivers().find((x) => x.receiver === e.receiver);
            if (t) void t.sender.replaceTrack(e.track);
        };
        return pc;
    }

    /** A new newest message: the chat's row carries it, as the real `chatlist <Item>` does. */
    #touch(jid: string, tail: Message, unread: number): void {
        let chat = this.#chats.find((c) => c.jid === jid);
        if (!chat) {
            chat = {
                jid,
                name: jid.split('@')[0] ?? jid,
                groupchat: false,
                autojoin: false,
                last_activity: tail.timestamp,
                unread: 0,
                unread_mentions: 0,
                approved: true,
                groups: [],
                pinned: 0,
            };
            this.#chats.push(chat);
        }
        chat.last_activity = tail.timestamp;
        chat.last_message = tail;
        chat.unread += unread;
        // A new message, either way, brings a closed chat back (chatlist.tcl).
        chat.closed = false;
        this.#emit('chatlist', 'Item', { acc: ACCOUNT, item: chat as unknown as JsonValue });
    }

    /** The backup at a transfer path, or the crate's refusals. */
    #backupAt(path: string): MockBackup {
        const bytes = this.#xfer.get(path);
        if (!bytes) throw new Error(`${path}: no such file`);
        let file: Partial<MockBackup> | null = null;
        try {
            // A plain document is the JSON behind an XML prologue, as far as the mock goes.
            const text = new TextDecoder().decode(bytes).replace(/^<\?xml[^>]*>(<!--mock-->)?/, '');
            file = JSON.parse(text) as Partial<MockBackup>;
        } catch {
            file = null;
        }
        if (!file || ![0, 1, 2].includes(file.aimbak as number) || !Array.isArray(file.accounts)) {
            throw new Error('not a backup: neither a sealed file nor an XML document');
        }
        return file as MockBackup;
    }

    #sortedChats(): ChatEntry[] {
        return [...this.#chats].sort((a, b) => b.last_activity - a.last_activity);
    }

    #emit(module: string, name: string, args: Record<string, JsonValue>): void {
        // A copy, as the wire would make one: the handlers edit the rows they
        // hold in place, and an event carrying that same object would reach
        // a view as "unchanged", where a real backend's never is.
        giveIds(this.#history);
        giveChatIds(this.#chats, this.#history);
        eventIds(module, name, args, this.#history);
        if (module === 'calls') this.#callMoved(name, args);
        this.#send(['event', module, name, structuredClone(args)]);
    }

    /** A call of the mock's own as its events move it, for `calls list` (calls.tcl's states). */
    #callMoved(name: string, args: Record<string, JsonValue>): void {
        const call = this.#calls.get(String(args.sid ?? ''));
        if (!call) return;
        // Over, however it came to be told (a `mock callEvent` too): nothing to list, nothing to answer.
        if (name === 'Ended' || name === 'Failed') {
            this.#calls.delete(call.sid);
            call.pc?.close();
        } else if (name === 'Ringing') call.peerRinging = true;
        else if (name === 'MediaOpen' && call.state !== 'active') call.state = 'connecting';
        else if (name === 'Active') call.state = 'active';
    }

    #send(frame: InboundFrame): void {
        this.#onFrame?.(frame);
    }

    #later(fn: () => void, extraMs = 0): void {
        const t = setTimeout(() => {
            this.#timers.delete(t);
            fn();
        }, this.#latencyMs + extraMs);
        this.#timers.add(t);
    }
}

const UNIMPLEMENTED = Symbol('unimplemented');

/**
 * Whether a file would go straight to the contact's device (JINGLE-FT.md
 * §3.2). The mock has no peer, so nobody's unless `mock uploadFails` named
 * one; a test that wants the direct path may register its own answer over
 * this one.
 */
mockHandler('message.p2p_target', (args, ctx) => String(ctx.state.get(`p2p:${String(args.chat ?? '')}`) ?? ''));

/**
 * What the mock writes for a backup: enough to inspect, refuse and restore.
 * `aimbak` is the crate's version: 2 sealed, 0 a plain document (1 is the
 * 0.3.x file, which the mock never writes but would inspect).
 */
/** account.tcl's WayOf: the route's kind for a device link, '' for none. */
function wayOf(r: { proxy: string; tor: boolean; i2p: boolean } | undefined): string {
    return r?.tor ? 'tor' : r?.i2p ? 'i2p' : r?.proxy ? 'proxy' : '';
}

interface MockBackup {
    aimbak: 0 | 1 | 2;
    format: 'aimbak1' | 'pie-sealed' | 'pie';
    created: number;
    passphrase: string;
    passwords: boolean;
    accounts: string[];
    /** Since libtacky 1.5: each account's way (its proxy's password in a sealed file with passwords alone), pin and whether it was enabled. */
    ways?: Record<string, { proxy: string; tor: boolean; i2p: boolean; pin: boolean; enabled: boolean }>;
    entries: Array<{ name: string; size: number }>;
}

/** One scripted call and, once media is up, the peer that answers it. */
interface MockCall {
    sid: string;
    acc: string;
    peer: string;
    video: boolean;
    pc: RTCPeerConnection | null;
    /** A video content we send on was added since (`set_video`, or the page's offer). */
    videoLocal?: boolean;
    /** Our video content is marked as the screen (`set_screen_share`). */
    screen?: boolean;
    /** The session's first offer and answer are through: an offer after is a renegotiation. */
    negotiated?: boolean;
    /** Rung at us, rather than ours. */
    incoming?: boolean;
    /** calls.tcl's state: `proposed` or `ringing`, then `connecting`, `active`. */
    state?: string;
    /** The peer's device rings (`<Ringing>`). */
    peerRinging?: boolean;
}

function hasWebRtc(): boolean {
    return typeof RTCPeerConnection !== 'undefined';
}

/** The page's own origin, or a plausible one when there is no page. */
function origin(): string {
    return typeof location === 'undefined' ? 'http://localhost' : location.origin;
}

/** A stand-in colour: a hue from the text's characters, at a saturation and lightness near the real ones. */
function mockColor(text: string): string {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
    const c = 0.9;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    const m = 0.45 - c / 2;
    const hex = (v: number) => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, '0');
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * A recorded note's marks as the backend stores them on the row: `kind`
 * with its length, and the size XEP-0446 carries.
 */
function noteOf(args: Args): Partial<Attachment> {
    const out: Partial<Attachment> = {};
    if (args.kind === 'voice' || args.kind === 'video_note') out.kind = args.kind;
    // `-animation 1`: the share read back as a GIF, as a receiver reads https://ns.another.im/animation/0.
    else if (args.animation === 1 || args.animation === true) out.kind = 'animation';
    if (Number(args.duration) > 0) out.duration = Number(args.duration);
    if (Number(args.width) > 0) out.width = Number(args.width);
    if (Number(args.height) > 0) out.height = Number(args.height);
    return out;
}

/** A room's bare JID: the chat list's `?join` is its mark, not part of it. */
function bare(jid: string): string {
    return jid.replace(/\?join$/, '');
}

/** A send's `silent` (https://ns.another.im/silent/0) as the stored row keeps it: `silent: true`, else nothing. */
function silentOf(args: Args): Partial<Message> {
    return { ...(wireBool(args.silent) ? { silent: true } : {}), ...spoilerOf(args) };
}

/** A send's XEP-0382 `spoiler` and `spoiler_hint` as libtacky keeps them on the row, else nothing. */
function spoilerOf(args: Args): Partial<Message> {
    return wireBool(args.spoiler) ? { spoiler: true, spoiler_hint: String(args.spoiler_hint ?? '').trim() } : {};
}

/**
 * `send_file -caption` and `-reply_to_ts` on the row the
 * mock stored: the caption is folded into it as libtacky folds its caption
 * message (`content.caption`, `caption_ts`), the reply its own.
 */
function captioned(row: Message, args: Record<string, unknown>): void {
    const caption = String(args.caption ?? '').trim();
    if (caption && row.content?.type === 'media') {
        row.content.caption = caption;
        row.caption_ts = row.timestamp + 1;
    }
    if (args.reply_to_ts) {
        row.reply_to_ts = Number(args.reply_to_ts);
        row.reply_fallback = true;
    }
}

/** A setting's name now (setting.tcl RENAMED): the one before is still taken, and `<Changed>` says the new one alone. */
function settingName(key: unknown): string {
    return key === 'matrix_e2e_enabled' ? 'olm_enabled' : String(key ?? '');
}

/** A setting's place in the mock's map: the installation's by its key, an account's (`acc`) apart. */
function settingKey(args: Record<string, unknown>): string {
    const key = settingName(args.key);
    return args.acc ? `${String(args.acc)}\u001f${key}` : key;
}
