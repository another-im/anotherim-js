import type { Store } from './store.js';

/*
 * The one thing the chat page needs from the wallet module without carrying
 * it: which payment request a "payment required" row belongs to, so its
 * sheet can open. The module registers the lookup (`views/payment-sheet.ts`);
 * a build without it (MODULES leaving the wallet out) registers nothing and
 * the chat page says the request cannot be opened here.
 */

export interface PaymentRow {
    acc: string;
    session: string;
}

export type PaymentLookup = (store: Store, acc: string, chat: string, ids: string[]) => PaymentRow | undefined;

let lookup: PaymentLookup | null = null;

export function registerPaymentLookup(fn: PaymentLookup): void {
    lookup = fn;
}

/** The pending payment request behind a message, or undefined without the module or a match. */
export function paymentRowFor(store: Store, acc: string, chat: string, ids: string[]): PaymentRow | undefined {
    return lookup ? lookup(store, acc, chat, ids) : undefined;
}
