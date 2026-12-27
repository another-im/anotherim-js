import type { Args, ErrorFrame, JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';

/**
 * Mock handlers a feature adds for its own methods, so the dev server answers
 * them without every feature editing `mock-transport.ts`'s one switch.
 *
 * A handler gets the args and a context with the mock's state and its two
 * moving parts; it returns the result (a request's reply, ignored for a
 * notify) or throws to answer with an error frame. Registered by the
 * feature's `mock/<feature>.ts`, imported from `mock/features.ts`.
 *
 * The switch in `mock-transport.ts` is tried first, so a handler here never
 * shadows one there.
 */
export interface MockContext {
    /** The account the call is for (`args.acc`, else the mock's own). */
    acc: string;
    /** The conversation: `args.chat` under `message`, `args.jid` elsewhere. */
    jid: string;
    chats: ChatEntry[];
    history: Record<string, Message[]>;
    settings: Map<string, string>;
    /** Per-feature scratch state, kept for the life of the transport. */
    state: Map<string, unknown>;
    emit(module: string, name: string, args: Record<string, JsonValue>): void;
    later(fn: () => void, extraMs?: number): void;
    /**
     * Whether the mock's timed script is on (`MockTransport`'s `autoScript`):
     * a startup that stages something by itself a while later asks this, so
     * a test or a smoke screen that turned the script off stays still.
     */
    scripted: boolean;
    /** The bytes the page left at a transfer path (`files.put`), or undefined. */
    file?(path: string): Uint8Array | undefined;
    /** Whether the mock has the account, and whether it is enabled: what libtacky's `Require` and `Row` read. */
    account?(acc: string): 'none' | 'disabled' | 'enabled';
    /** Every account the mock has, enabled or not. */
    accounts?(): string[];
    /** An enabled account built again and connected, as `account enable` does after an answer that changes how it dials. */
    reenable?(acc: string): void;
    /** The rooms in the list whose OMEMO members (`room_status`) include `jid`. */
    memberRooms?(jid: string): string[];
    /** `omemo <RoomStatus>` for a room, as libtacky tells it when what it counts moved. */
    roomStatusTold?(room: string): void;
    /** Whether a send to the chat goes out OMEMO-encrypted (`omemo is_enabled`; never through a gateway). */
    encrypts?(jid: string): boolean;
    /** Whether the page puts files up itself, as in a browser (`Transport.hostUploads` off). */
    pageUploads?: boolean;
}

export type MockHandler = (args: Args, ctx: MockContext) => JsonValue | void | Promise<JsonValue>;

/** A refusal with libtacky's own code beside its words (`ErrorDetail`, 1.5.0). */
export class MockRefusal extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}

/** What a thrown handler is answered with. */
export function refusalFrame(token: number, err: unknown): ErrorFrame {
    const message = err instanceof Error ? err.message : String(err);
    return err instanceof MockRefusal ? ['error', token, message, { code: err.code }] : ['error', token, message];
}

const handlers = new Map<string, MockHandler>();

/** `method` is "module.method", as the switch spells it. */
export function mockHandler(method: string, fn: MockHandler): void {
    handlers.set(method, fn);
}

export function findMockHandler(method: string): MockHandler | undefined {
    return handlers.get(method);
}

const startups: Array<(ctx: MockContext) => void> = [];

/**
 * Something a feature's corner of the world does by itself once the mock
 * account has connected -- a contact request arriving, say -- so `make dev`
 * shows it without anyone asking.
 */
export function mockStartup(fn: (ctx: MockContext) => void): void {
    startups.push(fn);
}

export function mockStartups(): ReadonlyArray<(ctx: MockContext) => void> {
    return startups;
}

/**
 * Which world the mock is: `showcase` once showcase.ts swapped the fixtures
 * for the README's, when the startups that knock (a contact request, the
 * gateway's) keep still; `plain` a server of chats and ordinary rooms alone
 * (`MockTransport.plainServer`): no gateway, no MUX service.
 */
export const mockWorld = { showcase: false, plain: false };
