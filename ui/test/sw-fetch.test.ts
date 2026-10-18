import { describe, expect, it, vi } from 'vitest';

/*
 * The service worker's fetch handler (push/sw.ts): a navigation is the
 * network's, its answer kept as the offline shell; the OAuth callback page
 * a browser tab's sign-in comes back to is left alone, or the shell would
 * become that page.
 */

type Listener = (e: unknown) => void;

async function loadWorker() {
    const listeners = new Map<string, Listener>();
    vi.stubGlobal('self', {
        location: { origin: 'https://web.example' },
        addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
        registration: {},
        clients: { claim: async () => undefined, matchAll: async () => [] },
    });
    vi.resetModules();
    await import('../src/push/sw.js');
    return listeners.get('fetch')!;
}

function navigate(fetchHandler: Listener, url: string) {
    const respondWith = vi.fn();
    fetchHandler({ request: { method: 'GET', url, mode: 'navigate' }, respondWith });
    return respondWith;
}

describe('the service worker’s fetch', () => {
    it('leaves the OAuth callback to the network and never keeps it as the shell', async () => {
        const onFetch = await loadWorker();
        vi.stubGlobal('fetch', vi.fn(async () => new Response('x')));
        vi.stubGlobal('caches', { open: async () => ({ put: async () => undefined }), match: async () => undefined });
        expect(navigate(onFetch, 'https://web.example/oauth/callback?code=c&state=s')).not.toHaveBeenCalled();
        expect(navigate(onFetch, 'https://web.example/')).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});
