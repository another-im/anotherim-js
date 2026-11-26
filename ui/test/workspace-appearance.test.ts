// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { chatStyles } from '../src/state/chat-style.js';
import { currentTheme, setThemeOverride } from '../src/state/theme.js';
import { accentColour, setAccentOverride } from '../src/state/accent.js';
import { appearanceKeys, appearanceOf, workspaceAppearance } from '../src/state/workspace-appearance.js';
import type { TagFilter } from '../src/protocol/generated/api.js';
import '../src/views/features.js';
import '../src/views/workspace-editor-sheet.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * A workspace's Appearance (the user, 2026-11-26): its wallpaper, light or
 * dark, accent and avatars' shape, kept in its record (libtacky's workspace
 * keys) and in force while it is in front: chat > workspace > app.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const URL_PIC = `aesgcm://storage.another.im/f/1/w.jpg#${'ab'.repeat(12)}${'cd'.repeat(32)}`;

type Lit = HTMLElement & { updateComplete: Promise<unknown> };

afterEach(() => {
    setThemeOverride(null);
    setAccentOverride(null);
    document.documentElement.style.removeProperty('--avatar-radius');
    document.documentElement.style.removeProperty('--avatar-radius-room');
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function opened() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { backend, store };
}

describe('a workspace appearance', () => {
    it('reads and writes the record keys: values out of their sets left out, a picture by its aesgcm:// URL', () => {
        expect(appearanceOf({ theme: 'dark', accent: '#c9a0dc', shape: 'rounded', wallpaper: `image ${URL_PIC}` })).toEqual({
            theme: 'dark',
            accent: '#c9a0dc',
            shape: 'rounded',
            wallpaper: 'image',
            picture: URL_PIC,
        });
        expect(appearanceOf({ theme: 'sepia', accent: 'red', shape: 'star', wallpaper: 'image https://x/y.jpg' })).toEqual({
            theme: '',
            accent: '',
            shape: '',
            wallpaper: '',
            picture: '',
        });
        expect(appearanceKeys({ theme: 'auto', accent: '', shape: 'square', wallpaper: 'plain', picture: '' })).toEqual({ theme: 'auto', shape: 'square', wallpaper: 'plain' });
    });

    it("is in force while its workspace is in front: theme, accent, avatars' shape, and the chat's wallpaper between the chat's own and the app's", async () => {
        const { backend, store } = await opened();
        const wa = workspaceAppearance(store);
        const before = currentTheme();
        const other = before === 'day' ? 'dark' : 'light';
        const w = await tags(store).save({ name: 'Look', filter: { theme: other, accent: '#80cbc4', shape: 'square', wallpaper: 'plain' } as TagFilter });
        workspaces(store).select(w.id);
        await waitUntil(() => wa.current.shape === 'square');
        expect(currentTheme()).toBe(before === 'day' ? 'night' : 'day');
        expect(accentColour()).toBe('#80cbc4');
        expect(document.documentElement.style.getPropertyValue('--avatar-radius')).toBe('10%');
        expect(document.documentElement.style.getPropertyValue('--avatar-radius-room')).toBe('10%');
        const cs = chatStyles(store);
        expect(cs.styleFor(ACC, { jid: PAVEL, groupchat: false })).toMatchObject({ source: 'workspace', wallpaper: 'plain' });
        // A chat's own style wins over the workspace's.
        await cs.apply(ACC, PAVEL, { wallpaper: 'pattern', accent: 'theme', dim: 0 });
        expect(cs.styleFor(ACC, { jid: PAVEL, groupchat: false }).source).toBe('chat');
        // Back to a workspace without one: the app's own again.
        const plain = await tags(store).save({ name: 'Bare', filter: {} });
        workspaces(store).select(plain.id);
        await waitUntil(() => wa.current.shape === '');
        expect(currentTheme()).toBe(before);
        expect(accentColour()).not.toBe('#80cbc4');
        expect(document.documentElement.style.getPropertyValue('--avatar-radius')).toBe('');
        await backend.stop();
    });

    it('is edited in the workspace editor and saved with the record', async () => {
        const { backend, store } = await opened();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        const w = await tags(store).save({ name: 'Work', filter: { symbol: '⚙' } as TagFilter });
        store.ui.open('workspace-editor', { id: w.id });
        await overlays.updateComplete;
        const ed = overlays.shadowRoot!.querySelector('aim-workspace-editor-sheet') as Lit;
        await ed.updateComplete;
        const card = ed.shadowRoot!.querySelector('aim-ws-appearance') as Lit;
        await card.updateComplete;
        const root = card.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.ws-theme [data-value="dark"]')!.click();
        root.querySelector<HTMLButtonElement>('[data-accent="purple"]')!.click();
        root.querySelector<HTMLButtonElement>('.ws-shape [data-value="rounded"]')!.click();
        await ed.updateComplete;
        ed.shadowRoot!.querySelector<HTMLFormElement>('form#ws-editor')!.requestSubmit();
        await waitUntil(() => (workspaces(store).list.find((x) => x.id === w.id)?.filter as Record<string, unknown>)?.shape === 'rounded');
        const f = workspaces(store).list.find((x) => x.id === w.id)!.filter as Record<string, unknown>;
        expect([f.theme, f.accent, f.shape, f.symbol]).toEqual(['dark', '#c5aef5', 'rounded', '⚙']);
        await backend.stop();
    });
});
