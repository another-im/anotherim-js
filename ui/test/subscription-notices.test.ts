// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cardPreview, isService, messagePreview, subscriptionLine, type Message } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/rows/service-row.js';
import type { AimServiceRow } from '../src/views/rows/service-row.js';
import { summaryOf } from '../src/push/envelope.js';
import { notice as pushNotice, wantsContact } from '../src/push/notice.js';

/*
 * A contact request and its answer as rows of the contact's chat (libtacky
 * 1.2.23, the user's ruling of 2026-11-18): one centred line each in the
 * chat, and the chat list's preview, so the chat stays once answered.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

function notice(type: string, over: Record<string, unknown> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: '',
        is_outgoing: false,
        content: { type, body: 'English words', ...over },
    } as unknown as Message;
}

describe('subscription notices', () => {
    it('words each type, the request with its line', () => {
        expect(subscriptionLine({ type: 'subscription_request', status: '' })).toBe('Subscription request');
        expect(subscriptionLine({ type: 'subscription_request', status: ' hi, it is Ann ' })).toBe('Subscription request: hi, it is Ann');
        expect(subscriptionLine({ type: 'subscription_approved' })).toBe('Contact request accepted');
        expect(subscriptionLine({ type: 'subscription_accepted' })).toBe('Added to contacts');
        expect(subscriptionLine({ type: 'text' })).toBe('');
    });

    it('draws as a service row and previews in the chat list in the reader\'s words', async () => {
        const m = notice('subscription_request', { status: 'from the meetup' });
        expect(isService(m)).toBe(true);
        expect(cardPreview(m)).toBe('Subscription request: from the meetup');
        expect(messagePreview(m, false)).toBe('Subscription request: from the meetup');
        expect(previewParts(notice('subscription_approved'), false).words).toBe('Contact request accepted');
        const row = document.createElement('aim-service-row') as AimServiceRow;
        row.message = notice('subscription_accepted');
        document.body.appendChild(row);
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.what')!.textContent).toBe('Added to contacts');
    });
});


describe('a contact request\'s push (mod_apush kind subscribe)', () => {
    it('reads the kind and the line, and words the notice under the asker\'s name, opening their chat', () => {
        const s = summaryOf(JSON.stringify({ v: 2, kind: 'subscribe', account: 'ann@x', chat: 'reed@y', name: 'Reed', status: ' hi,  from the meetup ' }));
        expect(s).toMatchObject({ kind: 'subscribe', sender: 'reed@y', name: 'Reed', status: ' hi,  from the meetup ' });
        const n = pushNotice({ v: 2, kind: 'message' }, { acc: 'ann@x' }, s);
        expect(n.title).toBe('Reed (reed@y)');
        expect(n.options.body).toBe('Wants to be your contact: hi, from the meetup');
        expect(n.options.data).toEqual({ acc: 'ann@x', jid: 'reed@y' });
        expect(pushNotice({ v: 2 }, { acc: 'ann@x' }, summaryOf('{"kind":"subscribe","chat":"reed@y"}')).options.body).toBe('Wants to be your contact');
        expect(wantsContact('')).toBe('Wants to be your contact');
        // A status on any other kind is not read.
        expect(summaryOf('{"kind":"message","chat":"reed@y","status":"x"}').status).toBeUndefined();
    });
});
