import type { GatewayChat, GatewayChats } from './gateway-chat.js';
import type { Store } from './store.js';

/*
 * state/gateway-chat.ts asked by the modules the store itself is made of,
 * which cannot import it: by the feature it is in the store, that is there
 * from the start (state/mux-named.ts, state/omemo-chat.ts).
 */
const chats = (store: Store): GatewayChats | undefined => store.peekFeature<GatewayChats>('gateway-chat');

/** Whether a gateway stands behind the JID, as far as is known now. */
export function throughGateway(store: Store, acc: string, jid: string): boolean {
    return !!chats(store)?.gatewayFor(acc, jid);
}

/** The same once its domain has said. */
export async function gatewayBehind(store: Store, acc: string, jid: string): Promise<GatewayChat | null> {
    return (await chats(store)?.gatewayOf(acc, jid)) ?? null;
}
