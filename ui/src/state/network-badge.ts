import { t } from '../i18n/index.js';
import { roomOf } from '../protocol/model.js';
import type { Store } from './store.js';
import { gatewayChats, gatewayName, type GatewayChat } from './gateway-chat.js';
import { NETWORK_BADGES, showNetworkBadges } from './preferences.js';

/**
 * The network a contact lives on when it is not XMPP: the small mark at
 * the top left of their picture, the presence dot's size, the dot kept at
 * the bottom right as for anyone (the user, 2026-10-25: "small telegram
 * logo ... but not only telegram - if this contact is from foreign network
 * - show its network logo. option, enabled by default"; 2026-11-07: "the
 * old style: the presence dot back in its usual corner for every contact,
 * Telegram ones included, and the network badge in the top-left corner").
 * From 2026-11-04 to then the badge sat in the dot's place and a badged
 * contact had no dot ("move the network badge to the same place where the
 * online indicator is", "use network badges instead of status"), while a
 * Telegram contact's last seen read as offline; it reads as the away the
 * gateway sends now (last-activity.ts gatewayShow).
 *
 * Told by the gateway the chat goes through (state/gateway-chat.ts): its
 * XEP-0030 `gateway` identity's type, as the registry and the bridges
 * (tackygram, mod_matrix_gw, slidge, biboumi, spectrum) spell it. A type
 * we have no mark for still gets one, the plain bridge: the contact is on
 * another network all the same. No type at all -- a gateway known only by
 * its registration in the roster while its `disco info` could not be had,
 * as at a start before the account is connected (gateway-chat.ts
 * `#remembered`) -- is no network yet, and draws nothing until the type
 * comes: a bridge drawn there would turn into another network's mark a
 * moment later.
 */
export type Network =
    'telegram' | 'matrix' | 'whatsapp' | 'signal' | 'discord' | 'irc' | 'phone' | 'facebook' | 'slack' | 'skype' | 'email' | 'bridge';

/** A gateway identity's type, as a network we draw. */
export function networkOfKind(kind: string): Network {
    switch (kind.trim().toLowerCase()) {
        case 'telegram':
            return 'telegram';
        case 'matrix':
            return 'matrix';
        case 'whatsapp':
            return 'whatsapp';
        case 'signal':
            return 'signal';
        case 'discord':
            return 'discord';
        case 'irc':
            return 'irc';
        case 'sms':
        case 'sip':
        case 'pstn':
        case 'telephone':
        case 'phone':
            return 'phone';
        case 'facebook':
        case 'messenger':
        case 'facebook-messenger':
            return 'facebook';
        case 'slack':
            return 'slack';
        case 'skype':
            return 'skype';
        case 'smtp':
        case 'email':
        case 'mail':
            return 'email';
        default:
            return 'bridge';
    }
}

/** Whether the gateway has said which network it stands for: an identity type, which a roster-only guess has not. */
export function networkKnown(g: GatewayChat): boolean {
    return g.kind.trim() !== '';
}

/** The network's name, in a word: Telegram, IRC, Telephone; for the bridge, the gateway's own name or domain. */
function networkWord(n: Network, g: GatewayChat): string {
    switch (n) {
        case 'telegram':
            return 'Telegram';
        case 'matrix':
            return 'Matrix';
        case 'whatsapp':
            return 'WhatsApp';
        case 'signal':
            return 'Signal';
        case 'discord':
            return 'Discord';
        case 'irc':
            return 'IRC';
        case 'phone':
            return t('Telephone');
        case 'facebook':
            return 'Messenger';
        case 'slack':
            return 'Slack';
        case 'skype':
            return 'Skype';
        case 'email':
            return t('Email');
        case 'bridge':
            return gatewayName(g);
    }
}

/** The network behind a gateway in a word (Telegram, Matrix), '' for a bridge we know no network of. */
export function networkName(g: GatewayChat): string {
    const n = networkOfKind(g.kind);
    return n === 'bridge' ? '' : networkWord(n, g);
}

/** What the picture's badge says: the network, and its words ("Telegram contact", "Matrix room"). */
export interface NetworkBadge {
    network: Network;
    label: string;
}

/** The badge for a chat through this gateway: a contact's, or a bridged room's. */
export function networkBadge(g: GatewayChat, room = false): NetworkBadge {
    const network = networkOfKind(g.kind);
    const word = networkWord(network, g);
    return {
        network,
        label: room ? t('{network} room', { network: word }) : t('{network} contact', { network: word }),
    };
}

/**
 * What a picture asks for its badge (views/avatar.ts `useNetworkBadges`):
 * the badge for the JID, or null for one on XMPP itself, while it or its
 * network is not known yet, or with the badges switched off (NETWORK_BADGES).
 */
export function networkBadges(store: Store): {
    badge(acc: string, jid: string, room: boolean): NetworkBadge | null;
    subscribe(fn: () => void): () => void;
} {
    const chats = gatewayChats(store);
    return {
        badge(acc, jid, room) {
            if (!showNetworkBadges(store)) return null;
            // A room's chat JID carries the chat list's `?join` mark, which
            // the gateway lookup takes for no person's address: a Telegram
            // group or a Matrix room wore no badge (reported by tlasol).
            const g = chats.want(acc, roomOf(jid));
            return g && networkKnown(g) ? networkBadge(g, room) : null;
        },
        subscribe(fn) {
            const offChats = chats.subscribe(fn);
            const offSettings = store.settings.subscribe((key) => key === NETWORK_BADGES && fn());
            return () => {
                offChats();
                offSettings();
            };
        },
    };
}

/**
 * The network of the gateway a call's peer is behind, in a word ('' for a
 * bridge we know no network of), or null for a peer behind none: what a
 * call screen and `Calls` need to know a gateway's call keeps the
 * contents it started with (#153) and that our SAS covers only the leg to
 * the gateway (#156). Asked of the gateway's domain once when unknown.
 */
export function callGateway(store: Store, acc: string, peer: string): string | null {
    if (!acc || !peer) return null;
    const g = gatewayChats(store).want(acc, peer);
    return g ? networkName(g) : null;
}

/** `Calls` told where gateways are known (`callGateway`). */
export function useCallGateways(store: Store): void {
    store.callEngine.useGateway((acc, peer) => callGateway(store, acc, peer));
}
