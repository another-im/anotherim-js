import { describe, expect, it } from 'vitest';
import { chatNameOf } from '../src/state/person-name.js';
import type { Store } from '../src/state/store.js';

const ACC = 'ann@another.im';
const TOM = 'tom@another.im';

function store(chats: object[] = [], roster: object[] = [], card?: { fn?: string; nickname?: string }): Store {
    return {
        state: { chats, roster, activeAccount: ACC },
        hasFeature: () => !!card,
        feature: () => ({ get: () => card }),
    } as unknown as Store;
}

describe('what the chat with an address is called', () => {
    it('a person as the chat list calls them: our name, theirs, else the short address', () => {
        const row = { acc: ACC, jid: TOM, groupchat: false };
        expect(chatNameOf(store([{ ...row, name: 'Tommy', name_source: 'roster', source: 'roster' }]), ACC, TOM)).toBe('Tommy');
        expect(chatNameOf(store([{ ...row, name: 'Tom T', name_source: 'pep' }]), ACC, `${TOM}/phone`)).toBe('Tom T');
        for (const name of ['', TOM]) expect(chatNameOf(store([{ ...row, name }]), ACC, TOM)).toBe('tom');
        expect(chatNameOf(store([], [{ jid: TOM, name: '' }]), ACC, TOM)).toBe('tom');
    });

    it('one known to another account of ours by the name there', () => {
        const s = store([{ acc: 'ann@work.example', jid: TOM, groupchat: false, name: 'Tommy', name_source: 'roster', source: 'roster' }]);
        expect(chatNameOf(s, ACC, TOM)).toBe('Tommy');
    });

    it('with no chat open: the name they publish where it is known, else the address', () => {
        expect(chatNameOf(store([], [], { nickname: 'Tom T' }), ACC, TOM)).toBe('Tom T');
        expect(chatNameOf(store(), ACC, TOM)).toBe(TOM);
        expect(chatNameOf(null, ACC, TOM)).toBe(TOM);
    });

    it('a room by its name, never as a person of the same address', () => {
        const room = { acc: ACC, jid: 'tacky@rooms.example?join', groupchat: true, name: 'Tacky' };
        expect(chatNameOf(store([room]), ACC, 'tacky@rooms.example')).toBe('Tacky');
        expect(chatNameOf(store([room]), ACC, room.jid)).toBe('Tacky');
        expect(chatNameOf(store([room]), ACC, 'tacky@rooms.example/Kalev')).toBe('Kalev');
        expect(chatNameOf(store([{ ...room, name: 'tacky@rooms.example' }]), ACC, room.jid)).toBe('tacky@rooms.example');
    });
});
