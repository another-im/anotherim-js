# Push, notifications and the installable web app

Three situations, three mechanisms, one UI:

| where | while the app runs | while it does not |
|---|---|---|
| browser tab / installed PWA | the live session's `notify <Notify>` → the service worker's `showNotification` | **Web Push**: server → fpush → the browser's push service → `sw.js` |
| desktop (Tauri) | `notify <Notify>` → `notify_show` → `org.freedesktop.Notifications` | not yet (see "Left to do") |

Whatever shows a notice, it is one per chat, replaced as messages arrive,
withdrawn on `message <OwnRead>` (read here, in another tab, or on another
device), and a click opens the chat -- `NotificationController.cpp` and
`FdoNotifier.cpp`'s behaviour. tacky decides *whether* a message alerts (the
read watermark and a short delay; `taco_notify`), so the UI shows every
`<Notify>`.

## Web Push, end to end

```
 page                       tacky            ejabberd + mod_fpush        fpush (webpush module)     browser push service     sw.js
  | search services ------->  | disco#items/info on the domain
  |   finds pubsub/push with urn:another-im:webpush:0
  | adhoc execute #key ---->  | XEP-0050 -------------------------------> vapid-public-key, push-module
  | PushManager.subscribe(applicationServerKey = VAPID)  ------------------------------------------>  endpoint, p256dh, auth
  | X25519 pair (WebCrypto, private key non-extractable, IndexedDB)
  | push setTarget -------->  | XEP-0357 enable: node = base64url{e,k,a,t},
  |                           |   pushModule, fpushEncryptionPublicKey
                                            message for an offline session:
                                            summary sealed to the device key --> publish -->  RFC 8291 + VAPID POST --> push --> open envelope,
                                                                                                                              showNotification
```

- **Nothing is configured in the client.** The service and its key are found
  over XMPP: fpush answers disco#info as `pubsub/push` with the feature
  `urn:another-im:webpush:0`, and the command `urn:another-im:webpush:0#key`
  returns the VAPID key (another-fpush README, "Finding the key").
- **fpush stays stateless**: the node is the subscription (endpoint, p256dh,
  auth) plus a per-account tag, so it needs no database, as for APNs and FCM.
- **Nobody in the middle reads a message.** mod_fpush seals the summary to
  the X25519 key this browser registered (`fpushEncryptionPublicKey`,
  envelope v1: X25519 + HKDF-SHA256 + AES-256-GCM); fpush and the browser
  vendor's push service carry only that envelope, and `push/envelope.ts`
  opens it in the service worker. A browser without X25519 in WebCrypto
  registers no key and gets a notice that says only "New message".
- **tacky keeps the registration.** `push setTarget` persists the target and
  re-sends it on every fresh session; the page re-declares it on each connect
  so a rotated subscription replaces the old one (`removeTarget`).
- Turning it on is a button in *Notifications…* (the app menu): browsers
  refuse a permission prompt no click caused.

Code: `ui/src/state/push.ts` (controller), `ui/src/push/` (service worker,
envelope, IndexedDB store, notice text), `ui/src/state/notifications.ts`
(live notices, web and Tauri notifiers), `ui/src/views/notifications-sheet.ts`,
`src-tauri/src/notify.rs`. Tests: `ui/test/push.test.ts`,
`ui/test/envelope.test.ts` (against a vector sealed outside WebCrypto, the way
`mod_fpush_crypto.erl` seals), another-fpush's `fpush-webpush` tests.

## The installable app

`ui/public/manifest.webmanifest` and the icons (`tools/pwa-icons.sh`, from
another-im-qt's SVGs) make the web build installable; `sw.js`, bundled on
its own by `vite.config.ts` (`serviceWorkerPlugin`), caches the shell so an
installed app opens without the network. The worker is registered only on a
secure origin and never in the Tauri window (WebKitGTK gives its custom
scheme no workers); in `make dev` only with `?sw`.

## What a deployment needs

1. **mod_fpush** instead of mod_push on the XMPP server
   (another-server/ejabberd_modules/mod_fpush).
2. **another-fpush** as a component, with a `webpush` module and a VAPID key
   kept for good (a new key strands every subscription).
3. The web client on **https** (push and service workers need a secure
   context).

## Left to do

- **Desktop wake-ups.** A closed desktop app gets nothing. The route is
  UnifiedPush: register with a distributor over D-Bus, get an RFC 8030
  endpoint, and register it through the same fpush module, with the envelope
  opened by the app. Needs a D-Bus-activatable service and the decrypt path in
  the shell.
- **The rig.** another-server's rig does not yet run mod_fpush and
  another-fpush together, so the whole path has not been exercised against a
  real server and a real browser push service; each piece is tested alone.
- **Sender names.** The service worker names the sender by JID; the roster
  names are in the page, not in IndexedDB.
