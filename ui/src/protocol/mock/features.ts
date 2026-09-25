/*
 * Every feature's mock handlers (`handlers.ts`), imported for the side effect.
 * One line per feature; when two branches collide here, keep both lines.
 * The optional modules sit behind their `__MODULE_<NAME>__` define as
 * `views/features.ts` does, so a build without a module mocks nothing of it.
 */
import './accounts.js';
import './omemo.js';
import './preferences.js';
import './chat.js';
import './contacts.js';
import './people.js';
import './push.js';
import './media.js';

if (__MODULE_MUC3__) {
    await import('./rooms.js');
    await import('./muc3.js');
}
if (__MODULE_CALLS__) {
    await import('./calls.js');
    await import('./groupcall.js');
}
if (__MODULE_WEBXDC__) await import('./webxdc.js');
if (__MODULE_WALLET__) await import('./wallet.js');
if (__MODULE_EESTI__) await import('./eesti.js');
if (__MODULE_SECRET__) await import('./otr.js');
