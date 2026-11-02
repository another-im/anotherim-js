import { describe, expect, it } from 'vitest';
import { networkBadge } from '../src/state/network-badge.js';

/* Every network the badge has a word for, as a contact's picture says it. */

describe('the network badge’s words', () => {
    it('names each network the gateways spell', () => {
        const label = (kind: string) => networkBadge({ jid: `${kind}.example`, kind, name: '' }).label;
        expect(['whatsapp', 'signal', 'discord', 'messenger', 'slack', 'skype', 'smtp', 'irc'].map(label)).toEqual([
            'WhatsApp contact',
            'Signal contact',
            'Discord contact',
            'Messenger contact',
            'Slack contact',
            'Skype contact',
            'Email contact',
            'IRC contact',
        ]);
        expect(networkBadge({ jid: 'irc.example', kind: 'irc', name: '' }, true)).toEqual({ network: 'irc', label: 'IRC room' });
    });
});
