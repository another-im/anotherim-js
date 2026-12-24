/**
 * The JSON protocol every another.im backend speaks, as libtacky's docs/using.md ("Requests, replies, events") and
 * `another-tacky/lib/tackywire/tackywire.tcl` define it. Three hosts speak
 * it today: anotherim-desktop over `tacky_send`, anotherim-gtk over a `tackyd-json`
 * pipe, and this client over `postMessage`.
 *
 * Nothing here knows how the frames travel; see `transport.ts`.
 */

/** Anything the backend will accept inside an argument object. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

/** The argument object of a request; the backend turns each key into `-key`. */
export type Args = Record<string, JsonValue | undefined>;

/** `["module","method",{args}]` -- fire and forget, no reply ever comes. */
export type NotifyFrame = [module: string, method: string, args: Args];

/** `["module","method",{args},token]` -- exactly one reply comes back. */
export type RequestFrame = [module: string, method: string, args: Args, token: number];

/** `["result",token,data]` */
export type ResultFrame = ['result', number, JsonValue];

/** `["error",token,message]`, and since libtacky 1.5.0 a fourth element, `ErrorDetail`, when it has something to say. */
export type ErrorFrame = ['error', number, string, { [k: string]: JsonValue }?];

/** `["event",module,"Name",{args}]` -- a broadcast, never a reply. */
export type EventFrame = ['event', module: string, name: string, args: Record<string, JsonValue>];

/** Everything the backend may send us. */
export type InboundFrame = ResultFrame | ErrorFrame | EventFrame;

/** Everything we may send the backend. */
export type OutboundFrame = NotifyFrame | RequestFrame;

export function isResult(f: InboundFrame): f is ResultFrame {
    return f[0] === 'result';
}

export function isError(f: InboundFrame): f is ErrorFrame {
    return f[0] === 'error';
}

export function isEvent(f: InboundFrame): f is EventFrame {
    return f[0] === 'event';
}

/**
 * Parse one inbound frame, rejecting anything that is not one of the three
 * shapes above. A backend that goes off-protocol must fail here and not three
 * layers up in a view.
 */
export function parseInbound(text: string): InboundFrame {
    return checkInbound(JSON.parse(text));
}

/** `parseInbound` for a frame already parsed (the Tauri shell sends runs of them as JSON). */
export function checkInbound(parsed: unknown): InboundFrame {
    if (!Array.isArray(parsed)) throw new TypeError('frame is not an array');
    const [kind] = parsed;
    if (kind === 'result' || kind === 'error') {
        // An error may bring its detail (code, condition, type) after the message.
        const detailed = kind === 'error' && parsed.length === 4 && typeof parsed[3] === 'object' && parsed[3] !== null;
        if (parsed.length !== 3 && !detailed) throw new TypeError(`${kind} frame needs 3 elements`);
        if (typeof parsed[1] !== 'number') throw new TypeError(`${kind} token is not a number`);
        if (kind === 'error' && typeof parsed[2] !== 'string') {
            throw new TypeError('error message is not a string');
        }
        return parsed as ResultFrame | ErrorFrame;
    }
    if (kind === 'event') {
        if (parsed.length !== 4) throw new TypeError('event frame needs 4 elements');
        if (typeof parsed[1] !== 'string' || typeof parsed[2] !== 'string') {
            throw new TypeError('event module/name are not strings');
        }
        return parsed as EventFrame;
    }
    throw new TypeError(`unknown frame kind ${JSON.stringify(kind)}`);
}
