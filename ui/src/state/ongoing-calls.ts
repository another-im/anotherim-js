import { t } from '../i18n/index.js';
import { sameChat } from '../protocol/model.js';
import { downWords, groupCallGrid, legDown, type GridCall } from './group-call-grid.js';
import { muxVoice } from './mux-voice.js';
import type { Store } from './store.js';
import type { SheetSpec } from './ui.js';
import { placeOf } from './voice-place.js';

/*
 * The group calls we are in that nothing on screen shows: a Muji or
 * MatrixRTC call or a MUX voice channel (state/group-call-grid.ts) whose
 * grid sheet is put aside -- minimized, or left behind by Back on a phone
 * for another chat, the list, another workspace. These get the call bar
 * (views/group-call-bar.ts), as a one-to-one call put aside gets the dock's
 * strip (views/call-dock.ts). A call a page draws itself (the guest's shell)
 * gets none.
 */

/** The keys of the group calls with no grid sheet open on them. */
export function minimizedGridCalls(store: Store, sheets: readonly SheetSpec[] = store.ui.state.sheets): string[] {
    const grid = groupCallGrid(store);
    const shown = new Set(sheets.filter((s) => s.kind === 'groupcall').map((s) => String(s.props.key ?? '')));
    // A voice channel's call drawn in place of its chat (state/voice-place.ts) is on screen too.
    const place = placeOf(store);
    return grid.keys().filter((k) => !shown.has(k) && !grid.isDrawnElsewhere(k) && !grid.barHeld(k) && !place?.shows(k));
}

/**
 * A group call's name: its chat's, else "Group call". A voice channel's
 * is its own (its #info's), before the name of its chat's row (mux-voice-0
 * §12: "Room · Voice"), else "Voice channel".
 */
export function gridCallTitle(store: Store, c: GridCall): string {
    const chat = c.chat || c.jid;
    // A Muji call held in a room names its chat by the bare address, the list by `?join`.
    const entry = store.state.chats.find((x) => sameChat(x, c.acc, chat) || sameChat(x, c.acc, `${chat}?join`));
    if (c.kind === 'muxvoice') return muxVoice(store).info(c.acc, c.jid)?.name || entry?.name || t('Voice channel');
    return entry?.name || t('Group call');
}

/**
 * What stands in place of the clock of a call that is not up: "Connecting…"
 * while joining, "Reconnecting…" when it was up before; in a Muji call with others none of whose media is up, that or
 * "Not connected" once every leg failed. '' for a call that is up.
 */
export function gridCallDown(c: GridCall): string {
    if (c.again) return t('Reconnecting…');
    if (c.phase !== 'live' || !c.since) return downWords('connecting');
    const legs = c.participants.map((p) => legDown(c, p));
    if (!legs.length || legs.includes('')) return '';
    return downWords(legs.includes('connecting') ? 'connecting' : 'failed');
}

/** How long we have been in it, ms; null while it is not up (`gridCallDown`). */
export function gridCallElapsed(c: GridCall, now = Date.now()): number | null {
    if (gridCallDown(c)) return null;
    return Math.max(0, now - c.since);
}
