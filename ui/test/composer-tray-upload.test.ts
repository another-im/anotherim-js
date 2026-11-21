// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

/*
 * A tile of the tray while its file goes up (state/staging.ts, as
 * anotherim-swift's ComposerTrayTile draws it): a ring at the upload's
 * share while it goes, a retry that says why when it failed, nothing once
 * it is up or for a file that waits for Send; Send stays live throughout.
 */

const file = (id: string, name: string) => ({ id, file: new File(['x'], name), name, size: 1, mime: 'text/plain', preview: '' });

async function composer(set: Partial<AimComposer>): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, set);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('a tray tile going up', () => {
    it('shows a ring at its share, a retry when it failed, and nothing once up', async () => {
        const el = await composer({
            tray: [file('q-1', 'a.txt'), file('q-2', 'b.txt'), file('q-3', 'c.txt'), file('q-4', 'd.txt')],
            staged: {
                'q-1': { state: 'uploading', loaded: 30, total: 100, error: '' },
                'q-2': { state: 'failed', loaded: 0, total: 100, error: 'file exceeds server limit (8 > 4)' },
                'q-3': { state: 'done', loaded: 100, total: 100, error: '' },
            },
        });
        const tiles = [...el.shadowRoot!.querySelectorAll('.tray .tile')];
        expect(tiles.length).toBe(4);
        const ring = tiles[0]!.querySelector('.up[role=progressbar]')!;
        expect(ring.getAttribute('aria-valuenow')).toBe('30');
        expect(ring.getAttribute('aria-label')).toBe('Uploading a.txt');
        const retry = tiles[1]!.querySelector('button.up') as HTMLButtonElement;
        expect(retry.title).toBe('Upload b.txt again: file exceeds server limit (8 > 4)');
        expect(tiles[2]!.querySelector('.up')).toBeNull();
        expect(tiles[3]!.querySelector('.up')).toBeNull();
        // Each tile keeps its cross.
        expect(tiles.every((t) => !!t.querySelector('button.x'))).toBe(true);
        const restage = vi.fn();
        el.addEventListener('restage', restage);
        retry.click();
        expect(restage).toHaveBeenCalledTimes(1);
        expect((restage.mock.calls[0]![0] as CustomEvent).detail).toEqual({ id: 'q-2' });
        expect((el.shadowRoot!.querySelector('.send') as HTMLButtonElement).disabled).toBe(false);
    });
});
