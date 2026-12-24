// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import '../src/views/features.js';
// The shell and what it draws: the chat view's own sheets (media, unreadable-info...) come in with it.
import '../src/views/app-shell.js';
import { registeredSheets } from '../src/views/sheets/registry.js';
import { dialogMeta, registeredDialogMetas } from '../src/state/dialogs.js';

/*
 * Every dialog kind the features register, as the registry knows it after
 * the unified dialogs (the user, 2026-10-27: "the unification of *ALL* modal
 * dialogs"): each has a meta, the modal ones carry the card size their
 * sheet had inline (unified-dialogs-design.md §1a), and in 0.7 only the
 * three things that sat beside the chat before -- contact info, a room's
 * details and people, the XML console -- can be anything but modal.
 */

/** The modal kinds' cards on a desktop: width, and height where there is one. */
const SIZES: Record<string, { width?: string; height?: string }> = {
    contacts: { width: '560px', height: '80%' },
    forward: { width: '480px', height: '600px' },
    'muc-invite': { width: '480px', height: '600px' },
    'share-to': { width: '480px', height: '600px' },
    'new-chat': { width: '480px', height: '600px' },
    'sticker-packs': { width: '520px', height: '80%' },
    calls: { width: '480px', height: '80%' },
    media: { height: '70%' },
    disco: { width: '640px' },
    'server-info': { width: '480px', height: '600px' },
    'verify-keys': { width: '440px' },
    'mtproto-key': { width: '380px' },
    'media-browser': { width: '680px' },
    'sticker-pack': { width: '440px' },
    adhoc: { width: '420px' },
    'add-contact': { width: '440px' },
    'join-room': { width: '440px' },
    invite: { width: '380px' },
    presence: { width: '340px' },
    'profile-edit': { width: '520px' },
    'profile-setup': { width: '400px' },
    delivery: { width: '560px' },
    'mute-chat': { width: '420px' },
    'blocked-contacts': { width: '480px' },
    'gateway-register': { width: '420px' },
    'room-settings': { width: '520px' },
    captcha: { width: '420px' },
    'log-view': { width: '960px' },
    'send-location': { width: '420px' },
    'share-contact': { width: '440px' },
    'relink-device': { width: '420px' },
    threads: { width: '380px' },
    account: { width: '640px' },
    'app-pin': { width: '380px' },
};

/** The kinds whose card is the sheet's default (480 wide, as high as it needs) or sized by the kind itself. */
const DEFAULT_SIZE = [
    'encryption-info',
    'own-review',
    'backup',
    'message-text',
    'message-xml',
    'message-history',
    'unreadable-info',
    'media-viewer',
    // 640 as a list, 1180 by min(860px, 100%) as the desktop dialog: its own styles switch.
    'preferences',
];

/**
 * W2's kinds: the details column's and the console's (state/details.ts,
 * xml-console-dock.ts); and 0.8's companions in the right column (design §3b).
 */
const MAY_ATTACH = [
    'contact-info',
    'muc-details',
    'muc-people',
    'xml-console',
    'contacts',
    'calls',
    'media-browser',
    'disco',
    'server-info',
    'threads',
    'encryption-info',
    // A webxdc app's side pane (views/apphost-pane.ts, the owner's ruling of 2026-12-12).
    'apphost',
    // A MUX room's page, the panel on the right (views/mux-space.ts, the owner, 2026-12-17).
    'mux-space',
];

describe('dialog kinds', () => {
    it('every registered kind has a meta, modal among its surfaces', () => {
        const kinds = registeredSheets();
        expect(kinds.length).toBeGreaterThan(40);
        const metas = new Set(registeredDialogMetas());
        for (const kind of kinds) {
            expect(metas.has(kind), kind).toBe(true);
            expect(dialogMeta(kind).surfaces, kind).toContain('modal');
        }
    });

    it('the listed kinds are registered and carry their card size', () => {
        const kinds = new Set(registeredSheets());
        for (const [kind, size] of Object.entries(SIZES)) {
            expect(kinds.has(kind), kind).toBe(true);
            const meta = dialogMeta(kind);
            expect(meta.width, kind).toBe(size.width);
            expect(meta.height, kind).toBe(size.height);
        }
    });

    it('the default-sized kinds say no size', () => {
        const kinds = new Set(registeredSheets());
        for (const kind of DEFAULT_SIZE) {
            expect(kinds.has(kind), kind).toBe(true);
            expect(dialogMeta(kind).width, kind).toBeUndefined();
            expect(dialogMeta(kind).height, kind).toBeUndefined();
        }
    });

    // The console's Pop out and, since 0.7.9's call window (state/call-window.ts),
    // the call are the only kinds with a window of their own.
    it('none but the details column, the console and the companion kinds can be attached, and none is a window but the console and the call', () => {
        for (const kind of registeredSheets()) {
            const { surfaces } = dialogMeta(kind);
            if (!MAY_ATTACH.includes(kind)) expect(surfaces, kind).not.toContain('attached');
            if (kind !== 'xml-console' && kind !== 'call') expect(surfaces, kind).not.toContain('window');
        }
    });
});
