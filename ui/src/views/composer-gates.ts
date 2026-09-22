import type { TemplateResult } from 'lit';
import type { ChatEntry, Message } from '../protocol/model.js';
import type { Store } from '../state/store.js';

/**
 * What may stand in place of a chat's composer, `ChatPage.qml`'s
 * `presenceGate`: a feature registers a gate, and the first one that
 * answers with a template is drawn instead of `<aim-composer>`. The
 * Estonian edition's contacts-first gate is one (`eesti/presence-gate.ts`);
 * the plain edition registers none, so its composer is always there.
 */
export interface ComposerGateContext {
    store: Store;
    acc: string;
    chat: ChatEntry;
    /** The open chat's window of history, newest last. */
    messages: Message[];
}

export type ComposerGate = (ctx: ComposerGateContext) => TemplateResult | null;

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
