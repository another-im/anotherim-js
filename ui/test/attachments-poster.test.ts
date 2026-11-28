import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Transfer } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { Attachments } from '../src/state/attachments.js';
import { FakeXhr, installXhr, restoreXhr } from './state-cov-helpers-a.js';

/*
 * A video row's poster frame is an object URL of its own, beside the row's
 * src: it goes when the row's state is replaced and on `forget`, as the
 * src does (audit 2026-11-02 U1-3). Since the media cache (2026-11-28) a
 * chat switch or a history trim only lets go of both: they are revoked
 * when the cache evicts them, and a clip too large for the cache is
 * revoked on the switch as before.
 * happy-dom decodes no video, so the poster is stubbed.
 */
let posters = 0;
vi.mock('../src/protocol/thumbs.js', async (load) => ({
    ...(await load<typeof import('../src/protocol/thumbs.js')>()),
    videoPoster: async () => ({ src: `blob:poster-${++posters}`, blob: new Blob([new Uint8Array(4)]), width: 64, height: 36 }),
}));

class StubTransport implements Transport {
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {
        this.#onFrame = null;
    }
    send(frame: OutboundFrame) {
        const token = frame[3] as number | undefined;
        if (token === undefined) return;
        const result = `${frame[0]}.${frame[1]}` === 'setting.get' ? '' : null;
        queueMicrotask(() => this.#onFrame?.(['result', token, result as never]));
    }
}

async function make() {
    const backend = new Backend(new StubTransport(), { timeoutMs: 2000 });
    await backend.start();
    const seen = new Map<string, Transfer>();
    const a = new Attachments(new TackyApi(backend), (url, t) => seen.set(url, t));
    a.useOwnDomain(() => 'h');
    a.useAccount(() => 'me@h');
    return { a, seen };
}

async function settled(seen: Map<string, Transfer>, url: string): Promise<Transfer> {
    for (let i = 0; i < 300; i++) {
        const t = seen.get(url);
        if (t && t.state !== 'active') return t;
        await new Promise((r) => setTimeout(r, 1));
    }
    throw new Error(`${url} never settled`);
}

const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
let revoked: string[] = [];

beforeEach(() => {
    installXhr();
    revoked = [];
    let n = 0;
    URL.createObjectURL = () => `blob:src-${++n}`;
    URL.revokeObjectURL = (u: string) => void revoked.push(u);
    FakeXhr.answer = (x) => {
        x.response = new TextEncoder().encode('not really a video').buffer;
        x.finish(200);
    };
});
afterEach(() => {
    restoreXhr();
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
});

describe("a video row's poster", () => {
    it('is kept over a chat switch and drawn again, revoked once evicted', async () => {
        const { a, seen } = await make();
        a.want('https://h/clip.mp4', { mime: 'video/mp4' });
        const t = await settled(seen, 'https://h/clip.mp4');
        expect(t.poster).toMatch(/^blob:src-/);
        a.release();
        expect(revoked).not.toContain(t.poster);
        a.want('https://h/clip.mp4', { mime: 'video/mp4' });
        expect(a.get('https://h/clip.mp4')).toMatchObject({ state: 'done', src: t.src, poster: t.poster });
        a.release();
        a.useMediaQuota(0);
        expect(revoked).toEqual(expect.arrayContaining([t.src, t.poster]));
    });

    it('is revoked on a chat switch when the clip is too large for the media cache', async () => {
        const { a, seen } = await make();
        a.useMediaQuota(8);
        a.want('https://h/big.mp4', { mime: 'video/mp4' });
        const t = await settled(seen, 'https://h/big.mp4');
        expect(t.poster).toMatch(/^blob:poster-/);
        a.release();
        expect(revoked).toContain(t.poster);
        expect(revoked).toContain(t.src);
    });

    it('is revoked when the attachment is forgotten', async () => {
        const { a, seen } = await make();
        a.want('https://h/clip2.mp4', { mime: 'video/mp4' });
        const t = await settled(seen, 'https://h/clip2.mp4');
        await a.forget('https://h/clip2.mp4');
        expect(revoked).toContain(t.poster);
    });

    it("is let go with its row when the chat's window drops it (history trim), the other rows' kept", async () => {
        const { a, seen } = await make();
        a.want('https://h/far.mp4', { mime: 'video/mp4' });
        a.want('https://h/near.mp4', { mime: 'video/mp4' });
        const far = await settled(seen, 'https://h/far.mp4');
        const near = await settled(seen, 'https://h/near.mp4');
        expect(a.letGo(['https://h/far.mp4', 'https://h/never.mp4'])).toEqual(['https://h/far.mp4']);
        // Let go of, not revoked: the media cache holds it for the row's return.
        expect(revoked).not.toContain(far.src);
        a.useMediaQuota(0);
        expect(revoked).toEqual(expect.arrayContaining([far.src, far.poster]));
        // The row still shown is pinned: not evicted even at a quota of none.
        expect(revoked).not.toContain(near.src);
        expect(a.get('https://h/far.mp4')).toBeUndefined();
        expect(a.get('https://h/near.mp4')?.state).toBe('done');
    });
});
