import { t } from '../i18n/index.js';
import type { GroupCallGrid } from './group-call-grid.js';
import type { Store } from './store.js';

/*
 * One call at a time (PR 139 review VJ M2): a one-to-one call and a group
 * or voice call both take the microphone, and libtacky leaves only the
 * voice channels of the same room by itself. So joining a voice channel
 * while another call is up (a one-to-one call, a group call, another
 * room's voice), and answering or placing a one-to-one call while in a
 * group or voice call, first asks "Leave the current call?" and ends the
 * other call before going on.
 */

export interface OtherCalls {
    /** One-to-one calls of ours that are up or on their way (not one only ringing here). */
    direct: string[];
    /** The group-call grid's calls, by key. */
    groups: string[];
}

function hasOthers(o: OtherCalls): boolean {
    return o.direct.length > 0 || o.groups.length > 0;
}

/** The calls besides the one about to start: a one-to-one sid and a grid key to leave out. */
export function otherCalls(store: Store, except: { sid?: string; gridKey?: string; keep?: (key: string) => boolean } = {}): OtherCalls {
    const direct = Object.values(store.state?.calls ?? {})
        .filter((c) => c.sid !== except.sid && (c.state === 'active' || c.state === 'connecting' || (c.state === 'calling' && c.direction === 'outgoing')))
        .map((c) => c.sid);
    const grid = store.peekFeature?.<GroupCallGrid>('group-call-grid');
    const groups = grid ? grid.keys().filter((k) => k !== except.gridKey && !except.keep?.(k)) : [];
    return { direct, groups };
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
    const others = otherCalls(store, except);
    for (const sid of others.direct) store.callAction(sid, 'hangup');
    const grid = store.peekFeature?.<GroupCallGrid>('group-call-grid');
    if (grid) await Promise.all(others.groups.map((k) => grid.leave(k)));
    return true;
}
