import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';
import { OWN_DEVICE } from './omemo.js';

/*
 * Each account's privacy choices (libtacky issue #88, 1.4.0; sync-0.md §7.6):
 * the seven keys are account settings, `setting privacy_status` answers each
 * one's effective value and where it comes from. The mock never joins a sync
 * store, so an account without its own value takes the installation's (source
 * `installation`), else the key's unset meaning (`default`;
 * calls_from_strangers following messages_from_strangers). An installation
 * write that changes the installation's value sets every account's, as
 * libtacky's does, each told as the account's `<Changed>`.
 *
 * The verified tier is modelled as one entry per key with the device that
 * wrote it: this device's own writes put there unless it keeps its own
 * (`privacy_local`); another device's entry is taken at once (told as
 * `synced` with that device) unless this device keeps its own; switching
 * `privacy_local` back to 0 takes each entry that differs, told as synced
 * unless this device wrote it (privacy.tcl LocalChanged, Apply, Write).
 * `joined` (the first read done) is off until `mock.privacyJoin`; joined,
 * an unset account value is the key's default, no longer the installation's.
 * An account the mock does not have is refused, as libtacky's Require does.
 *
 * Another device's change, for a smoke screen or by hand:
 *
 *     anotherim.backend.notify('mock', 'privacySynced', { acc, key: 'send_chat_markers', value: '0', dev: 1717 })
 *     anotherim.backend.notify('mock', 'privacyDevices', { acc, devices: [{ dev: 1717, local: true }] })
 *     anotherim.backend.notify('mock', 'privacyJoin', { acc })
 */

export const MOCK_PRIVACY_KEYS = [
    'messages_from_strangers',
    'calls_from_strangers',
    'contacts_first',
    'send_chat_markers',
    'room_markers_public',
    'send_chat_states',
    'send_idle',
] as const;

const UNSET: Record<string, boolean> = {
    messages_from_strangers: false,
    contacts_first: false,
    send_chat_markers: true,
    room_markers_public: false,
    send_chat_states: true,
    send_idle: true,
};

const at = (acc: string, key: string) => `${acc}\u001f${key}`;

type Entry = { value: string; dev: number };

function tier(ctx: MockContext, acc: string): Map<string, Entry> {
    let t = ctx.state.get(`privacy-tier:${acc}`) as Map<string, Entry> | undefined;
    if (!t) ctx.state.set(`privacy-tier:${acc}`, (t = new Map()));
    return t;
}

const isKey = (key: string) => (MOCK_PRIVACY_KEYS as readonly string[]).includes(key);
const localOf = (ctx: MockContext, acc: string) => ctx.settings.get(at(acc, 'privacy_local')) === '1';

/** One key's effective value for the account, and its source, as `privacy_status` answers it. */
export function mockPrivacyValue(settings: Map<string, string>, acc: string, key: string, joined = false): { value: boolean; source: string } {
    const own = settings.get(at(acc, key)) ?? '';
    if (own === '0' || own === '1') return { value: own === '1', source: 'account' };
    const inst = joined ? '' : (settings.get(key) ?? '');
    if (inst === '0' || inst === '1') return { value: inst === '1', source: 'installation' };
    // Unset, it follows messages_from_strangers, and names where that value comes from.
    if (key === 'calls_from_strangers') return mockPrivacyValue(settings, acc, 'messages_from_strangers', joined);
    return { value: UNSET[key] ?? false, source: 'default' };
}

/** The store's entry written as the account's value, told as synced unless this device wrote it (privacy.tcl Write). */
function apply(ctx: MockContext, acc: string, key: string, e: Entry): void {
    if ((ctx.settings.get(at(acc, key)) ?? '') === e.value) return;
    ctx.settings.set(at(acc, key), e.value);
    ctx.emit('setting', 'Changed', { acc, key, value: e.value, ...(e.dev !== OWN_DEVICE ? { synced: true, dev: e.dev } : {}) });
}

mockHandler('setting.privacy_status', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    if (ctx.account && ctx.account(acc) === 'none') throw new Error(`Account doesn't exist: ${acc}`);
    const joined = ctx.state.get(`privacy-joined:${acc}`) === true;
    const values: Record<string, JsonValue> = {};
    const sources: Record<string, JsonValue> = {};
    for (const k of MOCK_PRIVACY_KEYS) {
        const v = mockPrivacyValue(ctx.settings, acc, k, joined);
        values[k] = v.value;
        sources[k] = v.source;
    }
    const devices = (ctx.state.get(`privacy-devices:${acc}`) as JsonValue[] | undefined) ?? [];
    return { joined, local: localOf(ctx, acc), devices, values, sources };
});

mockHandler('setting.set:before', (args, ctx) => {
    const key = String(args.key ?? '');
    const value = String(args.value ?? '');
    if (args.acc) {
        const acc = String(args.acc);
        if (key === 'privacy_local') {
            // Back to the account's values: each entry the store holds taken, nothing put.
            if (value !== '1' && localOf(ctx, acc)) for (const [k, e] of tier(ctx, acc)) apply(ctx, acc, k, e);
        } else if (isKey(key) && !localOf(ctx, acc)) tier(ctx, acc).set(key, { value, dev: OWN_DEVICE });
        return;
    }
    // An installation write that changes the installation's value sets every account's (the switch then stores it).
    if (!isKey(key) || (ctx.settings.get(key) ?? '') === value) return;
    for (const acc of ctx.accounts?.() ?? [ctx.acc]) {
        ctx.settings.set(at(acc, key), value);
        if (!localOf(ctx, acc)) tier(ctx, acc).set(key, { value, dev: OWN_DEVICE });
        ctx.emit('setting', 'Changed', { acc, key, value });
    }
});

/** Another device's entry: in the store, and taken at once unless this device keeps its own. */
mockHandler('mock.privacySynced', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    const key = String(args.key ?? 'send_chat_markers');
    const e = { value: String(args.value ?? '0'), dev: Number(args.dev ?? 1717) };
    tier(ctx, acc).set(key, e);
    if (!localOf(ctx, acc)) apply(ctx, acc, key, e);
    return null;
});

mockHandler('mock.privacyDevices', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    ctx.state.set(`privacy-devices:${acc}`, (args.devices as JsonValue[] | undefined) ?? []);
    return null;
});

mockHandler('mock.privacyJoin', (args, ctx) => {
    ctx.state.set(`privacy-joined:${String(args.acc ?? ctx.acc)}`, true);
    return null;
});
