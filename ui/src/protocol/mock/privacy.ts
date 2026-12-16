import type { JsonValue } from '../frames.js';
import { mockHandler } from './handlers.js';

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
 * Another device's change, for a smoke screen or by hand:
 *
 *     anotherim.backend.notify('mock', 'privacySynced', { acc, key: 'send_chat_markers', value: '0', dev: 1717 })
 *     anotherim.backend.notify('mock', 'privacyDevices', { acc, devices: [{ dev: 1717, local: true }] })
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

/** One key's effective value for the account, and its source, as `privacy_status` answers it. */
export function mockPrivacyValue(settings: Map<string, string>, acc: string, key: string): { value: boolean; source: string } {
    const own = settings.get(at(acc, key)) ?? '';
    if (own === '0' || own === '1') return { value: own === '1', source: 'account' };
    const inst = settings.get(key) ?? '';
    if (inst === '0' || inst === '1') return { value: inst === '1', source: 'installation' };
    // Unset, it follows messages_from_strangers, and names where that value comes from.
    if (key === 'calls_from_strangers') return mockPrivacyValue(settings, acc, 'messages_from_strangers');
    return { value: UNSET[key] ?? false, source: 'default' };
}

mockHandler('setting.privacy_status', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    const values: Record<string, JsonValue> = {};
    const sources: Record<string, JsonValue> = {};
    for (const k of MOCK_PRIVACY_KEYS) {
        const v = mockPrivacyValue(ctx.settings, acc, k);
        values[k] = v.value;
        sources[k] = v.source;
    }
    const devices = (ctx.state.get(`privacy-devices:${acc}`) as JsonValue[] | undefined) ?? [];
    return { joined: false, local: ctx.settings.get(at(acc, 'privacy_local')) === '1', devices, values, sources };
});

// An installation write that changes the installation's value sets every account's (the switch then stores it).
mockHandler('setting.set:before', (args, ctx) => {
    const key = String(args.key ?? '');
    if (args.acc || !(MOCK_PRIVACY_KEYS as readonly string[]).includes(key)) return;
    const value = String(args.value ?? '');
    if ((ctx.settings.get(key) ?? '') === value) return;
    for (const acc of ctx.accounts?.() ?? [ctx.acc]) {
        ctx.settings.set(at(acc, key), value);
        ctx.emit('setting', 'Changed', { acc, key, value });
    }
});

mockHandler('mock.privacySynced', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    const key = String(args.key ?? 'send_chat_markers');
    const value = String(args.value ?? '0');
    ctx.settings.set(at(acc, key), value);
    ctx.emit('setting', 'Changed', { acc, key, value, synced: true, dev: Number(args.dev ?? 1717) });
    return null;
});

mockHandler('mock.privacyDevices', (args, ctx) => {
    const acc = String(args.acc ?? ctx.acc);
    ctx.state.set(`privacy-devices:${acc}`, (args.devices as JsonValue[] | undefined) ?? []);
    return null;
});
