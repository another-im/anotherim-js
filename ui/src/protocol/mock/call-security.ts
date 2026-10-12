import type { JsonValue } from '../frames.js';

/**
 * What a real backend's `<Security>` carries once both DTLS fingerprints are
 * known: the two fingerprints (from which the page derives the key emoji,
 * state/call-emoji.ts), tacky's seven-emoji SAS and the OMEMO verdict.
 */
export function mockSecurity(acc: string, sid: string): Record<string, JsonValue> {
    return {
        acc,
        sid,
        encryption: 'omemo',
        device: 4242,
        trust: 'undecided',
        dtls_local: 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
        dtls_remote: '0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0:0F:1E:2D:3C:4B:5A:69:78:87:96:A5:B4:C3:D2:E1:F0',
        sas: [9, 26, 2, 54, 40, 31, 11],
        sas_emoji: ['🐓', '🌽', '🦁', '🚀', '🎁', '🤖', '🐢'],
        sas_names: ['Rooster', 'Corn', 'Lion', 'Rocket', 'Gift', 'Robot', 'Turtle'],
    };
}
