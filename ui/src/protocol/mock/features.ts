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
import './quiet.js';
import './people.js';
import './push.js';
import './media.js';
import './profile.js';
import './rooms.js';

if (__MODULE_CALLS__) await import('./calls.js');
if (__MODULE_SECRET__) await import('./otr.js');
