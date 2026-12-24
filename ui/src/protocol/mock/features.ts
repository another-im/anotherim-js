/*
 * Every feature's mock handlers (`handlers.ts`), imported for the side effect.
 * One line per feature; when two branches collide here, keep both lines.
 * The optional modules' handlers come in through `virtual:optional-mocks`
 * (vite.config.ts), as `views/features.ts` takes the modules themselves, so
 * a build without a module mocks nothing of it.
 */
import './accounts.js';
import './omemo.js';
import './preferences.js';
import './chat.js';
import './room-threads.js';
import './mtproto.js';
import './otr.js';
import './contacts.js';
import './quiet.js';
import './people.js';
import './mood.js';
import './push.js';
import './media.js';
import './stickers.js';
import './content.js';
import './profile.js';
import './rooms.js';
import './captcha.js';
import './server-info.js';
import './ephemeral.js';
import './sessions.js';
import './group-calls.js';
import './catchup.js';
import './big-room.js';
import './matrix.js';
import './openpgp.js';
import './mux.js';
import './trusted-senders.js';
import './mux-voice.js';
import './quick-replies.js';
import './history-sync.js';
import './verify.js';
import './sync.js';
import './webxdc.js';
import './webapps.js';
import './certificates.js';
import './privacy.js';

import 'virtual:optional-mocks';
import './row-states.js';
import './notices.js';
