import type { PushEnv } from '../../state/push.js';
import type { PushRecord } from '../../push/keystore.js';

/**
 * The page's side of push for the mock (`?push=on|error|hold|none|ask|denied`,
 * boot.ts): WebKitGTK has no PushManager and the mock page no service
 * worker, so the push feature is given a stand-in for the desktop shell's
 * UnifiedPush connector instead (`PushEnv.shell`, as state/push.ts
 * `shellEnv` gives it), with notices allowed and push on, and its records
 * kept in memory rather than in the browser's IndexedDB. What a
 * registration then meets is the mode's: `on` an endpoint from the
 * distributor "ntfy" a moment later, `error` the connector's refusal when
 * none comes, `hold` no answer at all (the row stays at "Setting up…"),
 * `none` the same as `on`, for a server that lists no push service (boot
 * does not ask for `pushService` then): "Not offered by this server".
 * Two more are the browser's permission rather than the registration:
 * `ask`, notices not yet allowed and push off until a click allows them
 * (which the stand-in grants), `denied`, notices blocked for the site.
 */
export function mockPushEnv(mode: string): PushEnv {
    const kept = new Map<string, PushRecord>();
    let permission: NotificationPermission = mode === 'ask' ? 'default' : mode === 'denied' ? 'denied' : 'granted';
    let enabled: boolean | null = permission === 'granted' ? true : null;
    let seq = 0;
    const b64 = (n: number, url: boolean) => {
        const s = btoa(String.fromCharCode(...Array.from({ length: n }, (_, i) => (i * 29 + n + seq) & 0xff)));
        return url ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
    };
    return {
        supported: () => true,
        permission: () => permission,
        requestPermission: async () => (permission = permission === 'denied' ? 'denied' : 'granted'),
        registration: async () => null,
        x25519: async () => false,
        keystore: {
            get: async (acc) => kept.get(acc),
            put: async (r) => {
                kept.set(r.acc, r);
                return r.acc;
            },
            remove: async (acc) => {
                kept.delete(acc);
                return undefined;
            },
            all: async () => [...kept.values()],
        },
        enabled: { get: () => enabled, set: (on) => (enabled = on) },
        shell: {
            subscribe: (_vapid) =>
                new Promise((resolve, reject) => {
                    if (mode === 'hold') return;
                    setTimeout(() => {
                        if (mode === 'error') {
                            reject(new Error('the UnifiedPush distributor gave no endpoint'));
                            return;
                        }
                        seq++;
                        resolve({ endpoint: `https://ntfy.mock.another.im/up${b64(9, true)}`, p256dh: b64(65, true), auth: b64(16, true), envelope_key: b64(32, false) });
                    }, 300);
                }),
            distributor: () => 'ntfy',
            map: async () => undefined,
            unsubscribe: async () => undefined,
        },
    };
}
