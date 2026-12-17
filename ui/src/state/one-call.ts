import { t } from '../i18n/index.js';
import { callOver, type Call } from './calls.js';
import type { GroupCallGrid } from './group-call-grid.js';
import type { Store } from './store.js';

/*
 * One call at a time: a one-to-one call and a group
 * or voice call both take the microphone, and libtacky leaves only the
 * voice channels of the same room by itself. So joining a voice channel
 * while another call is up (a one-to-one call, a group call, another
 * room's voice), and answering or placing a one-to-one call while in any
 * other call -- one-to-one too, or one we are still placing (libtacky's
 * `calls start` does not refuse a second one, issue #255) -- first asks
 * "Leave the current call?" and ends the other call before going on.
 */

export interface OtherCalls {
    /** One-to-one calls of ours that are up or on their way (not one only ringing here), by card key. */
    direct: string[];
    /** The group-call grid's calls, by key. */
    groups: string[];
    /** A one-to-one call we placed is on its way to the backend and has no card yet. */
    starting: boolean;
}

function hasOthers(o: OtherCalls): boolean {
    return o.direct.length > 0 || o.groups.length > 0 || o.starting;
}

/**
 * Whether a one-to-one call holds the microphone or is going to: every one
 * that is not over, but for one only ringing at us. An outgoing call
 * ringing at the peer counts too (issue #255).
 */
export function callUp(c: Pick<Call, 'state' | 'direction'>): boolean {
    return !callOver(c) && !(c.direction === 'incoming' && c.state === 'ringing');
}

/** The calls besides the one about to start: a one-to-one card key and a grid key to leave out. */
export function otherCalls(store: Store, except: { key?: string; gridKey?: string; keep?: (key: string) => boolean } = {}): OtherCalls {
    const direct = Object.values(store.state?.calls ?? {})
        .filter((c) => c.key !== except.key && callUp(c))
        .map((c) => c.key);
    const grid = store.peekFeature?.<GroupCallGrid>('group-call-grid');
    const groups = grid ? grid.keys().filter((k) => k !== except.gridKey && !except.keep?.(k)) : [];
    return { direct, groups, starting: store.callEngine?.starting ?? false };
}

/** Whether any other call is up or on its way (`otherCalls`). */
export function anyOtherCall(store: Store, except: Parameters<typeof otherCalls>[1] = {}): boolean {
    return hasOthers(otherCalls(store, except));
}

/**
 * Ask before a second call and end the others when the user agrees: true
 * to go on (nothing else was up, or it was ended), false when they kept the
 * call they are in.
 */
export async function oneCallAtATime(store: Store, except: Parameters<typeof otherCalls>[1] & { still?: () => boolean } = {}): Promise<boolean> {
    if (!hasOthers(otherCalls(store, except))) return true;
    const ok = await store.ui.confirm({ title: t('Leave the current call?'), confirm: t('Leave'), danger: true });
    if (!ok) return false;
    // While the question was open the new call may have gone (the caller hung up): nothing is left for it.
    if (except.still && !except.still()) return false;
    // And the others are read again: one that ended meanwhile is not ended twice, one that started is.
    await endOtherCalls(store, except);
    return true;
}

/**
 * End every call but `except`'s, with no question: the one-to-one ones
 * (hung up), a start on its way (hung up as its sid comes back) and the
 * group calls (left). For an Answer the user already gave elsewhere -- the
 * Android notification's, whose shell ended its own other calls
 * (CallCoordinator.endOthers) and hands the call here as answered.
 */
export async function endOtherCalls(store: Store, except: Parameters<typeof otherCalls>[1] = {}): Promise<void> {
    const others = otherCalls(store, except);
    for (const key of others.direct) store.callAction(key, 'hangup');
    // A start still on its way is hung up as its sid comes back.
    if (others.starting) store.callEngine?.cancelStarts();
    const grid = store.peekFeature?.<GroupCallGrid>('group-call-grid');
    if (grid) await Promise.all(others.groups.map((k) => grid.leave(k)));
}
