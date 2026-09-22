import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../frames.js';
import type { ChatEntry, DataForm, Message, MessageContent, StorageStatus } from '../model.js';
import type { Transport } from '../transport.js';
import { ACCOUNT, AVATARS, CHATS, HISTORY, ROSTER, nowUs, share } from './fixtures.js';
import { findMockHandler, type MockContext } from './handlers.js';
import './features.js';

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
 * - `unknownMethodsError` defaults on, which is the §4.5 rule: a method we do
 *   not implement must still answer its token.
 */
export class MockTransport implements Transport {
    #onFrame: ((frame: InboundFrame) => void) | null = null;
    #chats: ChatEntry[] = structuredClone(CHATS);
    #history: Record<string, Message[]> = structuredClone(HISTORY);
    #timers = new Set<ReturnType<typeof setTimeout>>();
    #enabled = new Set<string>([ACCOUNT]);
    /** Each account's stored `websocket_url`, as the real backend keeps it; absent means TCP. */
    #websocketUrls = new Map<string, string>();
    #settings = new Map<string, string>([['theme', 'duck']]);
    #omemo = new Map<string, boolean>();
    #calls = new Map<string, MockCall>();
    #callSeq = 0;
    #featureState = new Map<string, unknown>();
    #latencyMs: number;
    #autoScript: boolean;
    #storageStatus: StorageStatus;

    constructor(options: { latencyMs?: number; autoScript?: boolean; storageStatus?: StorageStatus } = {}) {
        this.#latencyMs = options.latencyMs ?? 0;
        this.#autoScript = options.autoScript ?? true;
        this.#storageStatus = options.storageStatus ?? 'plaintext';
    }

    /** Move the store's state and tell the UI, as a finished migration would. */
    setStorageStatus(status: StorageStatus): void {
        this.#storageStatus = status;
        this.#emit('storage', 'MigrationComplete', {});
    }

    async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        // The real backend emits for already-known accounts as taco is built,
        // before anyone has asked it anything.
        this.#later(() => {
            this.#emit('account', 'Added', { acc: ACCOUNT });
            this.#emit('account', 'Enabled', { acc: ACCOUNT });
            this.#emit('conn', 'State', { acc: ACCOUNT, state: 'connecting' });
        });
        this.#later(() => this.#emit('conn', 'State', { acc: ACCOUNT, state: 'connected' }), 400);
        if (this.#autoScript) {
            this.#later(() => this.#incoming(), 6000);
            this.#later(() => this.#incomingCall(), 20000);
        }
    }

    send(frame: OutboundFrame): void {
        const [module, method, args, token] = frame as [string, string, Args, number | undefined];
        this.#later(() => this.#dispatch(module, method, args ?? {}, token));
    }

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
            let result = this.#call(module, method, args);
            if (result === UNIMPLEMENTED) {
                const handler = findMockHandler(`${module}.${method}`);
                if (handler) result = handler(args, this.#context(module, args)) ?? null;
            }
            if (result === UNIMPLEMENTED) {
                // §4.5: never go quiet. A notify has no token to answer, so
                // the only honest thing left is to say so in the console.
                if (token === undefined) {
                    console.warn(`mock backend: no such notify ${module}.${method}`);
                } else {
                    this.#send(['error', token, `unimplemented method ${module}.${method}`]);
                }
                return;
            }
            if (token !== undefined) this.#send(['result', token, result]);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (token !== undefined) this.#send(['error', token, message]);
            else console.error(`mock backend: ${module}.${method} threw`, err);
        }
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
        };
    }

    /** The columns `account.add` and `account.set` write; "" clears, as tacky stores it NULL. */
    #storeAccountFields(acc: string, args: Args): void {
        if (!('websocket_url' in args)) return;
        const url = String(args.websocket_url ?? '').trim();
        if (url) this.#websocketUrls.set(acc, url);
        else this.#websocketUrls.delete(acc);
    }

    #call(module: string, method: string, args: Args): JsonValue | typeof UNIMPLEMENTED {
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
            case 'account.list':
                return [ACCOUNT];
            case 'account.get':
                return {
                    acc,
                    jid: acc,
                    enabled: this.#enabled.has(acc),
                    resource: 'web',
                    websocket_url: this.#websocketUrls.get(acc) ?? '',
                };
            case 'account.add':
                this.#enabled.add(acc);
                this.#storeAccountFields(acc, args);
                this.#emit('account', 'Added', { acc });
                return null;
            case 'account.set':
                this.#storeAccountFields(acc, args);
                return null;
            case 'account.enable':
                this.#enabled.add(acc);
                this.#emit('account', 'Enabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'connecting' });
                this.#later(() => this.#emit('conn', 'State', { acc, state: 'connected' }), 500);
                return null;
            case 'account.disable':
                this.#enabled.delete(acc);
                this.#emit('account', 'Disabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return null;

            case 'storage.status':
                // A bare string, as `storage.tcl` returns it: `plaintext`,
                // `unlocked`, `locked`, `pending-encrypt`, `pending-decrypt`.
                return this.#storageStatus;
            case 'storage.unlock':
                if (this.#storageStatus !== 'locked') throw new Error('storage is not locked');
                if (String(args.passphrase ?? '') !== 'hunter2') throw new Error('incorrect passphrase');
                this.#storageStatus = 'unlocked';
                this.#emit('storage', 'Unlocked', {});
                return null;

            /*
             * The migration lifecycle, in `storage.tcl`'s words and order: a
             * request writes the marker (`pending-*`) for the next start, the
             * gate answers it with `encrypt`/`decrypt`, and `cancelPending`
             * drops it. The real migration reports per staged file; three
             * steps are enough to move the bar.
             */
            case 'storage.requestEncrypt':
                if (this.#storageStatus !== 'plaintext') throw new Error('storage is not plaintext');
                this.#storageStatus = 'pending-encrypt';
                return null;
            case 'storage.requestDecrypt':
                if (this.#storageStatus !== 'unlocked') throw new Error('storage is not unlocked');
                this.#storageStatus = 'pending-decrypt';
                return null;
            case 'storage.cancelPending':
                if (this.#storageStatus === 'pending-encrypt') this.#storageStatus = 'plaintext';
                else if (this.#storageStatus === 'pending-decrypt') this.#storageStatus = 'unlocked';
                else throw new Error('nothing is pending');
                return null;
            case 'storage.encrypt':
                if (this.#storageStatus !== 'pending-encrypt') throw new Error('storage is not plaintext');
                if (!String(args.passphrase ?? '')) throw new Error('a passphrase is required');
                for (let done = 1; done <= 3; done++) this.#emit('storage', 'MigrateProgress', { done, total: 3 });
                this.#storageStatus = 'unlocked';
                this.#emit('storage', 'Unlocked', {});
                return null;
            case 'storage.decrypt':
                if (this.#storageStatus !== 'pending-decrypt') throw new Error('storage is not unlocked');
                for (let done = 1; done <= 3; done++) this.#emit('storage', 'MigrateProgress', { done, total: 3 });
                this.#storageStatus = 'plaintext';
                return null;

            case 'chatlist.get':
                return this.#sortedChats() as unknown as JsonValue;
            case 'roster.get':
                return ROSTER as unknown as JsonValue;
            case 'roster.request':
                return null;
            case 'bookmarks.get':
                return this.#chats
                    .filter((c) => c.groupchat)
                    .map((c) => ({ jid: c.jid, name: c.name, nick: 'ann', autojoin: c.autojoin })) as JsonValue;
            case 'bookmarks.request':
                return null;

            case 'message.history':
                return (this.#history[jid] ?? []) as unknown as JsonValue;
            case 'message.send':
                this.#outgoing(jid, { type: 'text', body: String(args.body ?? '') });
                return null;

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
            case 'message.uploadSlot': {
                const name = String(args.name ?? 'file');
                return {
                    put_url: `/mock-upload/${encodeURIComponent(name)}`,
                    // Absolute, because an attachment url is fetched by the
                    // same rule a wire one is and a bare path is not one.
                    get_url: `${origin()}/mock-upload/${encodeURIComponent(name)}`,
                    headers: ['Authorization', 'Bearer mock'],
                    max_file_size: 10 * 1024 * 1024,
                    encrypt: this.#omemo.get(jid) ?? false,
                } as unknown as JsonValue;
            }
            case 'message.sendFile':
                // The thumbnail comes back on the row exactly as the backend
                // returns it: `attachment_dict` builds a `data:` URI and a
                // client renders that, never the `cid:` it arrived as.
                this.#outgoing(
                    jid,
                    share({
                        url: String(args.url ?? ''),
                        name: String(args.name ?? 'file'),
                        size: Number(args.size ?? 0),
                        mime: String(args.mime ?? ''),
                        thumb: String(args.thumb ?? ''),
                        thumb_width: Number(args['thumb-width'] ?? 0),
                        thumb_height: Number(args['thumb-height'] ?? 0),
                    }),
                );
                return null;
            case 'message.markOwnRead': {
                const chat = this.#chats.find((c) => c.jid === jid);
                if (chat) {
                    chat.unread = 0;
                    chat.unread_mentions = 0;
                    this.#emit('chatlist', 'Item', { acc, item: chat as unknown as JsonValue });
                }
                return null;
            }
            case 'message.react': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                const emoji = String(args.emoji ?? '');
                if (row) {
                    row.reactions = { ...row.reactions, [emoji]: { reactors: [acc], mine: true } };
                    this.#emit('message', 'Reactions', {
                        acc,
                        jid,
                        timestamp: row.timestamp,
                        reactions: row.reactions as unknown as JsonValue,
                    });
                }
                return null;
            }
            case 'message.retract': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                if (row) {
                    row.retracted = true;
                    row.content = undefined; // a tombstone carries no payload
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

            case 'muc.isJoined':
                return this.#chats.some((c) => c.jid === jid && c.groupchat);
            case 'muc.myNick':
                return 'ann';
            case 'muc.getSubject':
                return 'Tacky in the browser -- stage 5 is the crux';
            case 'muc.occupants':
                return [
                    { nick: 'ann', role: 'participant', affiliation: 'member', caps: caps() },
                    { nick: 'pavel', role: 'moderator', affiliation: 'owner', caps: caps(true) },
                    { nick: 'mira', role: 'participant', affiliation: 'member', caps: caps() },
                    { nick: 'reed', role: 'visitor', affiliation: 'none', caps: caps() },
                ] as unknown as JsonValue;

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
            case 'nick.get':
                return jid.split('@')[0] ?? jid;
            case 'setting.get':
                return this.#settings.get(String(args.key ?? '')) ?? '';
            case 'setting.set':
                this.#settings.set(String(args.key ?? ''), String(args.value ?? ''));
                this.#emit('setting', 'Changed', { key: String(args.key ?? ''), value: String(args.value ?? '') });
                return null;

            case 'omemo.setEnabled': {
                const on = args.value === true || args.value === 1 || args.value === '1';
                this.#omemo.set(jid, on);
                this.#emit('omemo', 'Enabled', { acc, jid, value: on });
                return on;
            }
            case 'omemo.isEnabled':
                return this.#omemo.get(jid) ?? false;
            case 'omemo.trustList':
                return [
                    {
                        device: 1837462,
                        active: true,
                        trust: 'trusted',
                        fingerprint: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f',
                    },
                    {
                        device: 993311,
                        active: true,
                        trust: 'undecided',
                        fingerprint: '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211',
                    },
                ] as unknown as JsonValue;
            case 'omemo.prepareChat':
                return null;

            case 'register.form':
                return REGISTER_FORM as unknown as JsonValue;

            case 'conn.pull':
                if (args.event === 'ConnError') return null;
                this.#emit('conn', 'State', {
                    acc,
                    state: this.#enabled.has(acc) ? 'connected' : 'disconnected',
                });
                return null;

            case 'audio.enumerateDevices':
                return {
                    capture: [{ id: 'default', name: 'Default microphone', default: true }],
                    playback: [{ id: 'default', name: 'Default output', default: true }],
                } as unknown as JsonValue;
            case 'audio.engine':
                // What the worker build answers: the page holds the peer
                // connection. Where there is none to hold, say native, so the
                // UI offers what would work.
                return hasWebRtc() ? 'remote' : 'native';

            /*
             * Calls. The signalling half is scripted -- propose, ringing,
             * proceed, in the real order and vocabulary -- and the media half
             * is a second `RTCPeerConnection` in this same page that answers
             * the first one's offer and echoes its tracks back. So `make dev`
             * has a call that really connects, over loopback, in which you
             * hear yourself: the honest most a backend stand-in can do, and
             * enough to exercise every line of `state/calls.ts`.
             */
            case 'calls.list':
                return [] as JsonValue;
            case 'calls.start': {
                const sid = `tk-mock-${++this.#callSeq}`;
                const to = String(args.to ?? '');
                const video = args.video === 1 || args.video === '1' || args.video === true;
                this.#calls.set(sid, { sid, acc, peer: to, video, pc: null });
                this.#emit('calls', 'Outgoing', { acc, sid, to });
                this.#later(() => this.#emit('calls', 'Ringing', { acc, sid }), 700);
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
                this.#emit('calls', 'Ended', { acc, sid });
                return null;
            }
            case 'calls.localDescription': {
                const call = this.#calls.get(String(args.sid ?? ''));
                if (call) void this.#applyDescription(call, String(args.type ?? ''), String(args.sdp ?? ''));
                return null;
            }
            case 'calls.localCandidate': {
                const call = this.#calls.get(String(args.sid ?? ''));
                void call?.pc?.addIceCandidate({ candidate: String(args.candidate ?? ''), sdpMid: String(args.mid ?? '') }).catch(() => undefined);
                return null;
            }
            case 'calls.mediaState': {
                const sid = String(args.sid ?? '');
                const call = this.#calls.get(sid);
                if (!call) return null;
                const state = String(args.state ?? '');
                if (state === 'connected') {
                    this.#verified(call);
                    this.#emit('calls', 'Active', { acc, sid });
                }
                if (state === 'failed') {
                    this.#calls.delete(sid);
                    call.pc?.close();
                    this.#emit('calls', 'Failed', { acc, sid, reason: 'media path failed (ICE/DTLS)' });
                    this.#emit('calls', 'MediaClose', { acc, sid });
                }
                return null;
            }
            case 'calls.mediaFailed': {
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

    /** Accept an outgoing message the way the real one does: pending, then confirmed. */
    #outgoing(jid: string, content: MessageContent): void {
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
            content,
        };
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, row, 0);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        // The real progression, in the real vocabulary: the server confirming
        // it is a `<Confirmed>` carrying an *empty* `server_status` -- there is
        // no value meaning "sent" -- and what happens after that is the peer's
        // word, on `remote_status`, under `<Status>`.
        this.#later(() => {
            row.server_status = '';
            this.#emit('message', 'Confirmed', {
                acc: ACCOUNT,
                jid,
                timestamp,
                newtimestamp: timestamp,
                server_status: '',
            });
        }, 350);
        this.#later(() => {
            row.remote_status = 'delivered';
            this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp, remote_status: 'delivered' });
        }, 1200);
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
            // A `text` content and nothing else: `messagestore` sends the
            // keys its shape has, so a mock that filled in an empty
            // `attachments` would be answering a question the real backend
            // leaves unanswered -- which is how `content.attachments.map`
            // came to throw in a browser and nowhere else.
            content: { type: 'text', body: 'The storage crate, mostly -- rusqlite is unconditional.' },
        };
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, row, 1);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        this.#emit('notify', 'Notify', { acc: ACCOUNT, jid, timestamp, nick: 'Pavel', unread: 1, mention: false });
    }

    // -- the loopback peer ---------------------------------------------

    /** Someone rings us: the card has to be answered or declined. */
    #incomingCall(): void {
        const sid = `tk-mock-${++this.#callSeq}`;
        const peer = 'pavel@another.im';
        this.#calls.set(sid, { sid, acc: ACCOUNT, peer, video: false, pc: null });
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
                this.#emit('calls', 'Active', { acc, sid });
            }, 300);
            return;
        }
        try {
            const pc = call.pc ?? this.#loopbackPc(call);
            await pc.setRemoteDescription({ type: type as RTCSdpType, sdp });
            if (type !== 'offer') return;
            // Echo: whatever arrives on a transceiver goes back out on it.
            for (const t of pc.getTransceivers()) {
                t.direction = 'sendrecv';
                if (t.receiver.track) void t.sender.replaceTrack(t.receiver.track);
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            this.#emit('calls', 'MediaRemote', { acc, sid, type: 'answer', sdp: pc.localDescription?.sdp ?? '' });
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
            };
            this.#chats.push(chat);
        }
        chat.last_activity = tail.timestamp;
        chat.last_message = tail;
        chat.unread += unread;
        this.#emit('chatlist', 'Item', { acc: ACCOUNT, item: chat as unknown as JsonValue });
    }

    #sortedChats(): ChatEntry[] {
        return [...this.#chats].sort((a, b) => b.last_activity - a.last_activity);
    }

    #emit(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#send(['event', module, name, args]);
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

/** One scripted call and, once media is up, the peer that answers it. */
interface MockCall {
    sid: string;
    acc: string;
    peer: string;
    video: boolean;
    pc: RTCPeerConnection | null;
}

function hasWebRtc(): boolean {
    return typeof RTCPeerConnection !== 'undefined';
}

/** The page's own origin, or a plausible one when there is no page. */
function origin(): string {
    return typeof location === 'undefined' ? 'http://localhost' : location.origin;
}

function caps(all = false) {
    return {
        kick: all,
        ban: all,
        make_moderator: all,
        grant_voice: all,
        revoke_voice: all,
        grant_membership: all,
        revoke_membership: all,
    };
}

/** A registration form with one field of every type the renderer handles. */
const REGISTER_FORM: DataForm = {
    title: 'Register an account',
    instructions: 'Choose a name and a password. The pond is small; be kind.',
    fields: [
        { type: 'fixed', label: '', required: false, value: ['This server is run by volunteers.'], options: [] },
        { name: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
        { name: 'password', type: 'text-private', label: 'Password', required: true, value: [], options: [] },
        { name: 'email', type: 'text-single', label: 'Email', desc: 'Only for password resets.', required: false, value: [], options: [] },
        {
            name: 'locale',
            type: 'list-single',
            label: 'Language',
            required: false,
            value: ['en'],
            options: [
                { label: 'English', value: 'en' },
                { label: 'Eesti', value: 'et' },
                { label: 'Русский', value: 'ru' },
            ],
        },
        {
            name: 'interests',
            type: 'list-multi',
            label: 'Interests',
            required: false,
            value: ['ducks'],
            options: [
                { label: 'Ducks', value: 'ducks' },
                { label: 'Tcl', value: 'tcl' },
                { label: 'Rust', value: 'rust' },
            ],
        },
        { name: 'bio', type: 'text-multi', label: 'About you', required: false, value: [], options: [] },
        { name: 'tos', type: 'boolean', label: 'I accept the terms', required: true, value: ['0'], options: [] },
    ],
};
