import type { AimTransferRing } from '../src/views/transfer-ring.js';

/**
 * The transfer ring (`<aim-transfer-ring>`) inside a row's shadow root,
 * drawn: `ring(root)` is the element, `inRing(root, sel)` a node of its own
 * shadow root, `ringText(root)` its numbers.
 */
export async function ring(root: ShadowRoot | Element | null | undefined, at = 0): Promise<AimTransferRing> {
    const all = [...(root?.querySelectorAll<AimTransferRing>('aim-transfer-ring') ?? [])];
    const r = all[at];
    if (!r) throw new Error('no transfer ring');
    await r.updateComplete;
    return r;
}

export async function inRing<T extends Element = HTMLElement>(root: ShadowRoot | Element | null | undefined, sel: string, at = 0): Promise<T | null> {
    return (await ring(root, at)).shadowRoot!.querySelector<T>(sel);
}

export async function ringText(root: ShadowRoot | Element | null | undefined, at = 0): Promise<string> {
    return ((await inRing(root, '.label', at))?.textContent ?? '').trim();
}
