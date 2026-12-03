import { chatAcc, roomOf } from '../protocol/model.js';
import { groupCallGrid } from './group-call-grid.js';
import { muxVoice } from './mux-voice.js';
import { mux } from './mux.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * A MUX voice channel's call in place of the chat (Discord's voice view):
 * the call's grid is drawn where the open chat's timeline and composer
 * would be, not in a sheet, and the list and the other chats stay in reach.
 *
 * The call is pinned to a chat, its anchor: the channel's own chat when it
 * has one (mux-voice-0 §12), else its room's. Joining opens the anchor and
 * shows the call there (`call`); Chat shows the anchor's timeline with the
 * call as a strip over it (`chat`) and back; opening any other chat puts
 * the call aside (`away`), where the dock's bar (group-call-bar.ts) keeps
 * it in sight and a tap on it brings the call back in place. Leaving the
 * call leaves the anchor's chat as it was.
 *
 * Only a shell with a main pane makes this (views/app-shell.ts); without it
 * (a test, the guest's page, a call window) the call keeps its sheet.
 * Muji and MatrixRTC calls keep theirs always.
 */

export type PlaceView = 'call' | 'chat' | 'away';

export class VoicePlace extends Observable {
    #store: Store;
    /** The call shown in place (`gridKey`), '' for none. */
    key = '';
    view: PlaceView = 'away';
    /** The chat the call is drawn in: account and room, lower case. */
    #anchor = { acc: '', jid: '' };
    /** The open chat as last seen, so only a change of it puts the call aside. */
    #seen = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        const grid = groupCallGrid(store);
        grid.inPlace = (k) => this.#take(k);
        grid.subscribe(() => {
            if (this.key && !grid.call(this.key)) this.#clear();
        });
        store.subscribe(() => {
            const now = this.#open();
            if (now === this.#seen) return;
            this.#seen = now;
            if (this.key && this.view !== 'away' && !this.anchorOpen()) this.#set('away');
        });
    }

    /** Whether the call is drawn in the main pane now, as the grid or as the strip. */
    shows(key: string): boolean {
        return !!key && key === this.key && this.view !== 'away' && this.anchorOpen();
    }

    /** Whether the open chat is the call's anchor. */
    anchorOpen(): boolean {
        const s = this.#store.state;
        return !!this.#anchor.jid && s.activeAccount === this.#anchor.acc && roomOf(s.openChat).toLowerCase() === this.#anchor.jid;
    }

    /** The grid with the chat's timeline, or back to the grid (the call's Chat, the strip's expand). */
    toggleChat(key: string): boolean {
        if (key !== this.key || !this.anchorOpen()) return false;
        this.#set(this.view === 'chat' ? 'call' : 'chat');
        return true;
    }

    /** The call the grid brings up (joined, or its bar tapped): in place, its anchor opened. */
    #take(k: string): boolean {
        const c = groupCallGrid(this.#store).call(k);
        if (!c || c.kind !== 'muxvoice') return false;
        const voice = muxVoice(this.#store);
        const channel = roomOf(c.jid).toLowerCase();
        const chat = voice.hasChat(c.acc, channel, false);
        const room = (voice.peekInfo(c.acc, channel)?.room || this.#roomRow(c.acc, channel)).toLowerCase();
        const jid = chat ? channel : room;
        if (!jid) return false;
        this.key = k;
        this.#anchor = { acc: c.acc, jid };
        this.#seen = this.#open();
        this.#set('call');
        // The room's page the call was joined from would stand over it.
        const ui = this.#store.ui;
        for (const sheet of ui.state.sheets.filter((x) => x.kind === 'mux-room')) ui.close(sheet.id);
        if (!this.anchorOpen()) {
            if (chat) void mux(this.#store).openChannel(c.acc, channel);
            else void this.#store.openChat(this.#rowJid(c.acc, room) || room, c.acc);
        }
        return true;
    }

    /** The room a channel's row knows, '' for none. */
    #roomRow(acc: string, channel: string): string {
        const row = this.#store.state.chats.find((x) => roomOf(x.jid).toLowerCase() === channel && chatAcc(x, this.#store.state.activeAccount) === acc);
        return row?.mux_room ?? '';
    }

    /** The room's own row as the list spells it (`?join` and all), '' for none. */
    #rowJid(acc: string, room: string): string {
        return this.#store.state.chats.find((x) => roomOf(x.jid).toLowerCase() === room && chatAcc(x, this.#store.state.activeAccount) === acc)?.jid ?? '';
    }

    #open(): string {
        const s = this.#store.state;
        return `${s.activeAccount}\n${s.openChat}`;
    }

    #set(view: PlaceView): void {
        if (view === this.view) {
            this.changed();
            return;
        }
        this.view = view;
        this.changed();
    }

    #clear(): void {
        this.key = '';
        this.view = 'away';
        this.#anchor = { acc: '', jid: '' };
        this.changed();
    }
}

/** The controller: made by the shell that draws calls in place. */
export function voicePlace(store: Store): VoicePlace {
    return store.feature('voice-place', (s) => new VoicePlace(s));
}

/** The controller if a shell made it; null where calls keep their sheet. */
export function placeOf(store: Store): VoicePlace | null {
    return store.peekFeature<VoicePlace>('voice-place') ?? null;
}
