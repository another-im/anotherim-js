import { css, type TemplateResult } from 'lit';
import type { ChatEntry, Message } from '../protocol/model.js';
import type { Store } from '../state/store.js';

/**
 * What may stand in place of a chat's composer, `ChatPage.qml`'s
 * `presenceGate`: a feature registers a gate, and the first one that
 * answers with a template is drawn instead of `<aim-composer>`. The
 * blocked contact's Unblock bar is one (`quiet-actions.ts`).
 */
export interface ComposerGateContext {
    store: Store;
    acc: string;
    chat: ChatEntry;
    /** The open chat's window of history, newest last. */
    messages: Message[];
}

export type ComposerGate = (ctx: ComposerGateContext) => TemplateResult | null;

/**
 * A gate's bar in the composer's place: one line of words and its buttons,
 * dim and small over a hairline. Each gate adds its wrap and spacing.
 */
export const gateStyles = css`
    :host {
        display: flex;
        align-items: center;
        gap: 8px 12px;
        padding: 12px 16px;
        border-top: var(--hairline-width, 1px) solid var(--hairline);
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .btn {
        flex: 0 0 auto;
    }
`;

const gates: ComposerGate[] = [];

export function registerComposerGate(gate: ComposerGate): void {
    gates.push(gate);
}

/** The first gate that closes, or null for the composer. */
export function composerGate(ctx: ComposerGateContext): TemplateResult | null {
    for (const gate of gates) {
        try {
            const t = gate(ctx);
            if (t) return t;
        } catch (err) {
            console.error('anotherim: a composer gate threw', err);
        }
    }
    return null;
}
