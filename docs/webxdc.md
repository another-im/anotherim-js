# Apps in chats (webxdc)

An app is a `.xdc` file (a zip of web files) sent into a chat with a
thread of its own (XEP-0491, as Cheogram and Monocles Chat send it).
Everyone in the chat who opens it runs the same app, and what one does
reaches the others as updates in that thread. libtacky keeps everything
of the app: the archive, read only by its bounded zip reader (`webxdc
describe`, `webxdc file`, `webxdc inspect`), the updates numbered per
instance, the realtime data. This client draws it and runs it sealed.

## The parts

- **The card** (`ui/src/views/rows/webxdc-card.ts`): the app's icon,
  name, document and summary and the last update's line. An app not on
  this device yet shows Download, unless the application has the same
  archive from elsewhere ("One copy per app"); nothing ever runs by itself. Open runs
  it; Save app keeps it for the Media sheet's Apps tab. A card is its
  message's: `describe` names the message (`id`), and libtacky answers
  only for the widget its instance serves, so a later .xdc of the same
  thread, or one that came in the clear into an encrypted chat, shows
  "This app cannot be opened here." and no Open (libtacky#85). An instance's
  cards are described anew on a widget row's `message <Edited>` (libtacky
  sends one whenever the app it serves changes, a retraction's included); a
  retracted message's card and the app it opened go; a chat's running apps
  close when its OMEMO setting really changes (not on a repeated
  `<Enabled>`), and one whose message is no app any more closes. A browser tab asks without the bytes
  first and hands over only the served message's (kept per card); a url a
  message offers twice under different media types is never fetched by
  itself.
- **The controller** (`ui/src/state/webxdc.ts`): reads the app's files
  out of libtacky (64 MiB and 2000 files at most), adds our own
  `webxdc.js` and hands them to a chrome; then moves updates, realtime
  data, "send to chat" and links between the chrome and libtacky. One
  chrome per instance; opening it again brings it to the front.
- **The chrome** (`ui/apphost.html`, `ui/src/apphost/`): our header (the
  app's icon and name, who sent it, a menu with its source code and
  Close) over one iframe holding the app. It imports lit, the window's
  title bar (`views/window-controls.ts`) and nothing else of the app: in a window of its own it is all there is. It hears the
  frame's own window alone, and checks every message (types, sizes) both
  ways (`apphost/protocol.ts`). A message past what a shell takes at once
  (an app's long history, a file for the chat) goes in pieces.
- **`webxdc.js`** (`ui/src/protocol/webxdc.ts` `webxdcScript`): the
  spec's API over postMessage to the chrome, made for each instance with
  `selfAddr` and `selfName` written in, so they are there at once.
- **The link** (`ui/src/state/apphost-link.ts`): how the main page
  reaches a chrome. CONTRACT of round webapps-1212.

## One copy per app

`ui/src/state/app-cache.ts` keeps each archive once for the whole
application, under the SHA-256 of its bytes as this device computed it, for
every chat and account. An archive goes in when it is first read from a
downloaded message, fetched in a browser tab, saved, come from the
account's saved apps, or sent. A card whose file is not downloaded asks
once (`app-look`): libtacky's own copy, then the cache, by the message
itself, by what was sent from here under its thread, or by the hash the
message claims. A claimed hash is only a word to look up by: what is found
hashes to it, checked again at every read. Only then does the card say
Download. An app without a hash is matched once it was downloaded.

libtacky does not yet hand the hash a share claims to the page
(`Attachment.sha256` is read where it is there): until it does, only a
direct file's address (`p2p:<sha-256>/…`) names one.

- On disk it is IndexedDB, all of it sealed with AES-256-GCM under a key of
  the installation in the backend's store (setting `app_cache_key`), where
  the encrypted attachments' keys are; the index is sealed too, the files'
  names are random. libtacky is handed the bytes, never a readable file.
- 32 MiB an archive, 128 MiB together, the longest unused going first.
- An archive stays while an account here refers to it (a card, a file it
  sent, a saved app). A retracted message, a removed saved app, a
  logged-out account (`state/account-files.ts`) let go of theirs; Start over
  takes all and the key.
- Only the archive is shared. What an app stores stays per instance.

## Instances

An instance is the first 32 hex digits of SHA-256 over `account|chat|app
id`: one origin, and one storage, per app in a chat of an account.

## Where it opens

In the side pane, as the profile and a room's members do: beside the chat
on a wide window, the whole window at 720 px and narrower. The pane's
header is the page's (`ui/src/views/apphost-pane.ts`): the app's icon and
name, who sent it, its source code, close, and on the desktop "Open in a
window".

- Linux: docked each time. The app is not in the page: the shell lays the
  chrome, a webview of its own (`app-N`, the same seal), over the pane's
  rectangle, which the page tells it on every change of layout
  (`apphost_place`), and hides it while anything of ours is over it: any
  layer (`views/modal-layer.ts` `layerOver`, the one place that knows: a new
  question counts by itself) or a floating notice where the two meet. The
  toast keeps to the left of the app. `state/apphost-dock.ts` does this for
  chat apps and mini apps alike.
  A contact's profile, a room's members or another app opened in the
  column moves the app to a window of its own; in a browser tab, which has
  none, the column stays the app's and they open over the window. "Open in a window" moves it to a window of its own; "Dock
  window" there brings it back. The app goes on as it is, nothing is loaded
  again. That window has one header, the chrome's (docs/webxdc-host.md "One
  header").
- Windows and macOS: a window of its own, with no "Dock window"
  (`apphost_docks`).
- Android: the shell's own activity, the whole screen.
- A browser tab: the chrome and the frame in the pane itself; no window.

## Sealed, per platform

| | Desktop (Tauri) | Android | Browser tab |
|---|---|---|---|
| Chrome | a webview over the side pane (Linux), or a window `app-N` of its own | AppHostActivity, its own WebView | in the side pane of the page |
| App's origin | `webxdc://<instance>.localhost` (Windows `http://webxdc.<instance>.localhost`) | `https://<instance>.xdc.localhost` | none (opaque, sandboxed) |
| Files | served from memory by the shell | served from memory by the shell | one document, written into `xdc-frame.html` |
| Storage | the engine's, per instance | the engine's, per instance | `localStorage` stood in for, kept by the page per instance (512 KiB); no IndexedDB |
| Network | CSP, blackhole proxy, no WebRTC, navigation guard (the shell) | CSP, network loads blocked, FILL500 (the shell) | CSP, sandbox and a script ("A browser tab") |

The frame's `sandbox` is `allow-scripts allow-forms allow-modals`,
with `allow-same-origin` only where the app's origin is its own (the
shells), never the page's. `allow=""`: no camera, microphone, location.

The app's files get the de-facto webxdc policy (Delta Chat's,
Cheogram's): its own files, inline code, data and blob URLs, nothing on
the network, `webrtc 'block'`. The shells add `base-uri 'self'` and
`form-action 'self'`.

### A browser tab

A tab has no second origin to give the app, and no service worker reaches
a sandboxed frame. So the app is folded into one document
(`bundleXdc`: scripts, styles and pictures inlined, `fetch` and
`XMLHttpRequest` answering the app's own paths), and the chrome writes it
into `ui/public/xdc-frame.html`, a loader the servers answer with a
policy of its own (`XDC_FRAME_CSP`: sandboxed, inline code, nothing on
the network, framed by the site alone): `tools/serve.py`,
`docker/web-image.nginx.conf`, `make dev` (vite.config.ts) and the WebKit
smoke say the same. A server that does not send it leaves the loader
under the site's policy, which refuses inline code: the app then does
not run. A script, picture or style sheet the app adds itself (SystemJS's
entry in a Vite legacy build) loads from its file as a blob: URL. Apps
that import ES modules, start workers or keep IndexedDB do not work so.
A deployment with a host for apps gives them an origin of their own instead
(below).

What does not work in one document, then: IndexedDB, Cache and service workers
in the app; ES modules importing siblings, and Workers; a page of the app
loading another of its pages by navigation; `fetch` of the app's files
beyond 4 MiB each.

A browser tab has the browser's own means and no more: the loader's policy
refuses every load and connection a CSP knows of (there is no proxy as in the
shells), and a script that goes first in every page of the app
(`SEAL_SCRIPT`, `sealHtml`) takes WebRTC from it as far as a script can. The
shells do more ("Sealed, per platform"). So before an app first runs in a tab
the reader is told that it may learn their IP address and send data out.
`make xdc-seal` checks the script in Chromium, and in Firefox where `FIREFOX`
names one.

The app's frame navigating itself is held by the page, not by the frame's
own policy: the page's `frame-src 'self'` (said aloud in index.html,
tools/serve.py and the web image's headers) refuses any other origin, the
sandbox refuses the window around it and popups, the loader's
`form-action 'none'` refuses forms, and `webxdc.js` turns an anchor and
`window.open` into a link the reader is asked about. The WebKit smoke's
`webxdc seal …` screens prove it: a hostile app (the mock's `webxdc
{hostile}`) tries `location.href`, `location.replace`, a refresh meta, an
anchor, a GET form, `top.location` and `window.open` toward another origin,
and none of it reaches that origin. Chromium is not run here.

What is left: a navigation of the frame to this site itself (`/index.html?
<data>`) is allowed by `frame-src 'self'` and reaches the web server, so
whatever the app put in the address is in the server's access log. The
servers answer such a request with nothing: nginx and tools/serve.py refuse
`Sec-Fetch-Dest: iframe` with 403 for every path but `/xdc-frame.html`
(`make test-web-redirects` probes the image's nginx; WebKitGTK sends the
header, the smoke's `webxdc seal same` sees it). An engine that sends no
`Sec-Fetch-Dest` gets the page itself, inside the sandbox, without its
origin. A server other than ours keeps whatever rules it has.

In a tab the reader is asked before an app's first run ("This app may learn
your IP address and send data out.", `state/webxdc-consent.ts`), in the one
document and on an origin of its own alike, once for each account and
content of the app, until the account is logged out. The shells do not ask.

### An origin of its own

Where `site.json` names a host for apps (`apps`, docs/building.md "A host for
apps"), an app in a tab runs at `https://<name>.<that host>` with the
engine's own storage: IndexedDB, ES modules, Workers and pages opening one
another work as in the shells. Its files never reach the server:

- `ui/public/xdc-relay.html`, a page of ours, frames the origin and passes the
  messages, as `web-frame.html` does for a web app: the page itself still
  frames its own origin alone. Its script adds `frame-src` with that one
  origin before the frame, so the app cannot navigate it elsewhere. It opens
  the app at the place it is told (an update's `href`), checked to be on that
  origin.
- The name is 32 random hex digits. `anotherim.xdcOrigins` in the page's
  localStorage is the only record of which instance lives where; the whole
  origin is in it, so an app stays where it is when the deployment names
  another host.
- `ui/src/state/xdc-origin.ts` opens the origin's `/xdc-app/boot.html` in a
  hidden frame first: it registers `sw.js` and puts the files into the
  origin's cache. The server lets our site alone frame it.
- `sw.js` answers every request out of that cache, always with the policy
  written in it (`XDC_ORIGIN_CSP`), so an app that writes to the cache cannot
  lift it. `SEAL_SCRIPT` goes first in each HTML page it answers; a document
  of any other kind (SVG, XML, a picture) gets no script and no origin. One
  that drops the worker finds a 404 from the server.
- Cookies belong to the host all apps share, so `SEAL_SCRIPT` puts
  `document.cookie` out of use, and `boot.js` deletes those it can see at each
  start and when the origin is emptied. An app that gets at them all the same
  can leave a mark for the others, or so many that the host's server refuses
  every request (431): apps do not open then until the browser's data for that
  host is deleted.
- `connect-src 'self'` lets an app ask its own host's server: a WebSocket, or
  the loader's three files. The server sees that, and answers nothing else.

What the page kept for the app before moves over at the first start there,
and is deleted once `boot.js` says it has it. From then on the app lives
there: when its origin does not answer in 5 seconds (offline, the host down)
it does not open ("No answer. Try again."), rather than start with an empty
storage beside the one it has. Logging an account out and Start over empty the
origins; one that does not answer stays on record and, after a logout, is
tried again with the account's other files.

An app that does not live there yet is one document as above with no host
named, no answer from it in 5 seconds, or in a browser that keeps no service
worker there. So it is in Safari always: a frame of another site keeps its
storage there only until Safari quits (webkit.org/tracking-prevention).

## What an app may do

- `sendUpdate`: at most 128000 bytes of payload; info 1000, document 200,
  summary 500 characters (longer words are cut); a burst of 20, then one
  a second (a runaway loop is cut, the spec asks apps for one per
  `sendUpdateInterval`, 10 s).
- `joinRealtimeChannel`: 128000 bytes a message, carried only while
  joined.
- `sendToChat`: asked first ("Put it in the message box?"), then the
  words or the file go into the composer; nothing is sent by itself.
- `importFiles`: the system's file picker. On Linux its filters are the
  shell's (src-tauri/src/file_chooser.rs): the types asked, then every file.
- A link (http, https, mailto, xmpp): the whole address is asked about
  first, then it opens outside (an xmpp: link in the app itself). For a web
  link the question warns that the site is an external one and may compromise
  the reader's privacy, as the webxdc spec asks.

In an OMEMO chat that reads only OMEMO 0.3 libtacky refuses updates
(`WEBXDC ENCRYPTED`) rather than send them in the clear: the app says so
in one line. A secret chat (OTR, Telegram's) takes no apps.

## An update's info, href and notify

- `info` is a line of the chat (libtacky's notice row `webxdc_info`,
  `views/rows/service-row.ts`): nobody's message, never unread, no notice.
  Pressed, it opens the app at the update's `href`
  (`WebxdcHost.openAt`); an app not on this device is shown by its card.
- `href` is a place inside the app (`appHref`): a file of its own with a
  query and a fragment. Anything else, and Open on the card, is index.html.
  The shells' frame loads that address, which the chrome has from the init,
  so it draws no frame before it. A browser tab has the one document: the
  query and the fragment are put into its address by `webxdc.js` before the
  app runs, and another page of the app is index.html there; on an origin of
  its own the relay page loads the address. An app that
  runs already is brought to the front as it is.
- `notify` goes out as the app gave it, texts cut to one line of 200
  characters. libtacky picks the one for us (our `selfAddr`, else `*`) and
  tells it as an ordinary `notify <Notify>` with `app_id`, a mention when it
  was for us by name, so the chat's mute and the rest hold, and only when the
  update came live. The notice is the chat's, the words led by the app's name;
  none while that app is in sight (`WebxdcHost.inSight`; Android
  `AppHosts.front`). No message stands behind it, so any read of the chat
  withdraws it, and so does the chat shown with nothing unread.
- An `href` or `notify` libtacky would refuse is left out
  (`apphost/protocol.ts`); the rest of the update goes.
- Updates filed before libtacky 1.5 have no line in the chat.

## Against the spec

What webxdc.org's spec asks and this client does not do:

- In a browser tab without an origin for the app: IndexedDB, a page of the app
  opening another of its pages, ES modules, Workers ("A browser tab").
- `selfAddr` in a one-to-one chat is `xmpp:` and our address, as XEP-0491
  says, so it is the same in every app; the spec wants another for each. In a
  room without occupant ids an account that has no OMEMO has another id on
  each of its devices.
- An app that runs already does not go to the `href` of a line pressed.
- `update.notify` is not among what `setUpdateListener` gives the app.
- `href` has no element in XEP-0491, so it goes in one of libtacky's
  (docs/protocol/webxdc-0.md there): other clients neither send nor read it.
- Monocles Chat encrypts under a namespace of its own
  (`urn:monocles:omemo-pq:1`), so apps are shared with it in unencrypted chats;
  encrypted ones were not tried.
- An app's `notify` that comes while the app is not connected is not told.

## Saved apps

The Media sheet's Apps tab keeps apps as the GIFs tab keeps GIFs
(`ui/src/state/apps.ts` on `synced-shelf.ts`): per account, in its sync
store (libtacky `docs/protocol/sync-0.md` §7.1, `app/<sha256>` →
`{"name","size","added","key","iv","parts"}`, the name the file's). The
bytes are in the account's own PEP, not on an upload service: sealed once
with AES-256-GCM under a fresh key, the ciphertext cut into parts of at
most 73728 bytes, each a `shared put_blob` in the `whitelist` audience with
no members (the account alone), named by shared items
`saved.<16 hex>.<n>`, four parts an item; `parts` lists their hashes in
order and the key stays in the sealed sync store. Another device fetches
an item's parts only when its cell is first shown or it is sent (`shared
fetch`, a few items at a time), joins and opens them, checks the hash, and
caches the bytes per account; a part missing or wrong greys the app, "Not
available" (a part missing is asked again once the account connects again:
the stream may have been down). Saves go one at a time, each `saved.*` item
right after its parts. One app is at most 4 MiB ("Too large to save"). GIFs and
apps share one pool, the whitelist data node's 900 parts (about 63 MiB).
When a save does not fit -- past 100 apps, past the pool, or refused by the
server or the store (`storage full`, `TACKY SHARED NODE_FULL`, `TACKY SYNC
FULL`, a late `sync <Failed>` resource-constraint) -- whole saved items go,
the least recently used first (`used`, written on a send when the one held
is a day old, else `added`), until it fits, and one line says "Removed {n}
old saved items to make room". Only a save on this device removes
anything. With nothing left to remove, what went up is retracted and the
app is not saved ("Storage full"); a server without shared items says "Not
supported by this server". Without
an OMEMO identity the store stays on the device and nothing is published.
Remove deletes the entry, then retracts its `saved.*` items. Name and icon
come from libtacky's `webxdc inspect` on the bytes, never from the entry;
an app not fetched yet shows the entry's name. Start over and removing the
account clear the cache. Nothing is fetched from any catalogue.

## The mock

`mock webxdc {jid?, here?}` puts the mock's own Counter app
(`ui/src/protocol/mock/webxdc-demo.ts`) in a chat with three presses
filed; `mock webxdc_update {jid, app_id, info?, href?, notify?}` is an update
of the peer's; the WebKit smoke's `webxdc …` screens open it.
