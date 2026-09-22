import type { JsonValue } from '../frames.js';
import { mockHandler } from './handlers.js';

/*
 * The MUC service's side of the world: what `conference.another.im` lists
 * when asked (disco#items, in the service's own order, with the occupant
 * counts some services put in the name), and the nick tacky joins with.
 */

const LISTED: Record<string, Array<{ jid: string; name: string; occupants: number }>> = {
    'conference.another.im': [
        { jid: 'tacky@conference.another.im', name: 'tacky', occupants: 4 },
        { jid: 'pond@conference.another.im', name: 'The duck pond', occupants: 12 },
        { jid: 'tcl@conference.another.im', name: 'Tcl 9 and friends', occupants: 0 },
        { jid: 'quiet@conference.another.im', name: '', occupants: 1 },
    ],
};

mockHandler('muc.discoverRooms', (args) => {
    const service = String(args.jid ?? '');
    const rooms = LISTED[service];
    if (!rooms) throw new Error(`remote-server-not-found: ${service}`);
    return rooms as unknown as JsonValue;
});

mockHandler('bookmarks.defaultNick', (_args, ctx) => ctx.acc.split('@')[0] ?? 'me');
