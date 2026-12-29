import { accountAppearance } from './state/account-appearance.js';
import { accountsState } from './state/accounts.js';
import { workspaceAppearance } from './state/workspace-appearance.js';
import { Backend, onNewerStore } from './protocol/backend.js';
import { linkTaken, showNewerStore } from './state/boot-failure.js';
import { gateHttp, routeHttpThroughBackend } from './protocol/http.js';
import { serveWorkerHttp } from './protocol/worker-http.js';
import { TauriTransport } from './protocol/tauri-transport.js';
import { WorkerTransport } from './protocol/worker-transport.js';
import { chosenBackend, workerUrl } from './protocol/backend-choice.js';
import type { Transport } from './protocol/transport.js';
import { Store, onStoreOpen } from './state/store.js';
import { oauthSignIn } from './state/oauth-signin.js';
import { desktopKey, mockDesktopKeyShell } from './state/desktop-key.js';
import { site } from './state/site.js';
import { StorageControl, installAutoEncrypt, mockDeviceUnlockShell } from './state/storage.js';
import { installWindowClose, tauriClose } from './state/window-close.js';
import { installCsiWatch, installNetworkWatch, installShellBack, installShellLiveness, pageWatchesNetwork } from './state/shell.js';
import { deviceLock, reopenLockChat } from './state/device-lock.js';
import './state/keyboard-pad.js';
import './state/new-installation.js';
import './state/secret-carry.js';
// The "Always download from" list's test, handed to every store as it opens.
import './state/trusted-senders.js';
import './state/shelf-hooks.js';
import './views/app-shell.js';
import { useAvatars, useNetworkBadges } from './views/avatar.js';
import { networkBadges } from './state/network-badge.js';
import { useTints } from './views/tint.js';
import { installEmptySpace } from './views/empty-space.js';
import { installNoZoom } from './views/no-zoom.js';
import { installUndoKeys } from './views/undo-keys.js';
import { idleReport } from './state/idle.js';
import { AndroidNotifier, Notifications, TauriNotifier, WebNotifier, chatSound, chosenNoticeSound, offerNoticeSound, windowFocused } from './state/notifications.js';
import { browserToldSource, pushTold, tauriToldSource } from './state/push-told.js';
import { chatScreen } from './state/chat-screen.js';
import { macDesktop, noticeShellSync, tauriNoticeShell } from './state/notice-shell.js';
import { tauriAttentionShell, windowAttention } from './state/window-attention.js';
import { useUndocked } from './state/undocked.js';
import { firstToken, mockPageWindows, otherWindowFocused, pageWindow, secondary, tauriWindows, usePageWindows } from './state/windows.js';
import { androidShell } from './state/android-shell.js';
import { muteShell, shellMuteSync } from './state/shell-mutes.js';
import { shellAccountNameSync } from './state/shell-account-names.js';
import { shellShortcutSync } from './state/shell-shortcuts.js';
import { installGroupCallShell } from './state/group-call-shell.js';
import { installNativeCalls } from './state/native-calls.js';
import { installCallSounds } from './state/call-sounds.js';
import { roomInvites } from './state/room-invites.js';
import { blockedStrangers } from './state/blocked-strangers.js';
import { captchas } from './state/captcha.js';
import { watchMuxMentions } from './state/mux-mentions.js';
import { watchNamedChannels } from './state/mux-named.js';
import { roomFollow } from './state/room-follow.js';
import { destroyedRooms } from './state/destroyed-rooms.js';
import { roomRefusals } from './state/room-refusals.js';
import { roomRemovals } from './state/room-removals.js';
import { watchNickFallback } from './state/nick-fallback.js';
import { watchInviteRefusals, watchSubjectRefusals } from './state/muc-room.js';
import { watchCreatedRooms } from './state/create-room.js';
import { pushOf } from './views/notifications-sheet.js';
import { Push, shellEnv } from './state/push.js';
import { Delivery, mockAndroidDeliveryEnv, mockDesktopDeliveryEnv, platformDeliveryEnv, type MockAndroid } from './state/delivery.js';
import { traceSink, traceTopics } from './trace.js';
import { reportPreviousBeat, watchLongTasks } from './long-tasks.js';
import { bootPhase, bootReady, bootSink } from './boot-watch.js';
import { consoleSink, forwardConsole } from './console-sink.js';
import { webappLogSink } from './state/webapp-log.js';
import { preferences } from './state/preferences.js';
import { startMark, startSink, startSynced, traceRequests, tracingStart, watchStart } from './startup-trace.js';
import { mockTrayShell, tauriTrayShell, trayOf, useTrayShell } from './state/tray.js';
import { mockWindowShell, tauriWindowShell, useWindowShell, windowFrame } from './state/window-frame.js';
import { installWindowFrame } from './views/window-controls.js';
import { installWindowTitle, unreadTotal } from './state/unread.js';
import { askToOpen, installLinkGuard, platformOpener } from './state/links.js';
import { installOsLinks, tauriOsLinks } from './state/os-links.js';
import { linkSystem, telegramHandler, useLinkSystem } from './state/telegram-handler.js';
import { telegramLinked } from './state/telegram-linked.js';
import { telegramLinks } from './state/telegram-open.js';
import { installInsertEmoji, windowListen } from './views/insert-emoji.js';
import { installPictureEdit } from './state/picture-edit.js';
import { installShareIn } from './state/share-in.js';
import { installDropGuard, shellTakesDrops, tauriDropRaise, tauriDrops, useDropRaise, useShellDrops } from './state/file-drop.js';
import { mailChats, parseMailInvite } from './state/chatmail.js';
import { roomLeft } from './state/room-left.js';
import { roomMirror } from './state/room-mirror.js';
import { routeHold } from './state/route-hold.js';
import { installOmemoModeReset } from './state/omemo-mode-reset.js';
import { tauriCallHost, useCallWindows } from './state/call-window.js';
import { tauriCallNotices, useCallNotices } from './state/call-notices.js';

/**
 * Boot, the second half: `main.ts` has put the palette and the language in
 * force and imports this module only then, so every view below is evaluated
 * with the catalogue loaded (`i18n/index.ts`).
 *
 * Which backend is behind the protocol is one decision, taken here and nowhere
 * else. Three hosts today, all speaking the same frames:
 *
 * - **tauri** -- `libtacky.a` linked into the desktop shell. Chosen on its own
 *   whenever the page is running in a Tauri window, because in that window
 *   there is no other sensible answer;
 * - **worker** -- Tacky under Emscripten in a Web Worker, which is what a
 *   plain browser gets once `make web` has put the wasm beside the page;
 * - **mock** -- an in-page stand-in, which is what a plain `npm run dev` gets.
 *
 * `?backend=` overrides, so the mock can be used inside the desktop app while
 * the UI is being worked on. The mock is in a build only where it is wanted
 * -- the dev server, and the smoke checks' build (`VITE_MOCK=1`, `make
 * build-mock`) -- and never in a release: there `?backend=mock` is the
 * worker, and the mock's code is not in the bundle at all.
 */
async function pickTransport(params: URLSearchParams): Promise<Transport> {
    const wanted = chosenBackend(params, TauriTransport.available());
    if (wanted === 'tauri') return new TauriTransport();
    if (wanted === 'mock') {
        // `?storage=locked` (or `pending-encrypt`, `pending-decrypt`)
        // starts the mock behind the storage gate, to work on it;
        // `?fresh` starts it with no account, for the welcome screen;
        // `?quiet` turns its timed script off (the message that arrives
        // at 6 s, the call at 20 s), for screens that must not change
        // under a check.
        const { MockTransport } = await import('./protocol/mock/mock-transport.js');
        // `?showcase`: the README's invented world instead of the test fixtures.
        if (params.has('showcase')) (await import('./protocol/mock/showcase.js')).useShowcase();
        // `?big` (or `?big=chats,contacts,rows`): a heavy user's world, for timing the lists (tools/perf/bench-lists-webkit.py).
        if (params.has('big')) (await import('./protocol/mock/big-world.js')).useBigWorld(params.get('big') ?? '');
        // `?keyonly` with `?storage=locked`: a store this device's key
        // alone opened, whose key the stand-in keyring (`?keyring=`) no
        // longer has -- the gate's "Your data cannot be opened".
        // `?long`: one more account whose address -- so whose name, with none chosen -- is very long (Send as's names).
        const withLong = (list: string[] | undefined) =>
            params.has('long') && list ? [...list, 'aleksandr.konstantinovich.verkhovensky-zadunaysky.the-longest-name@a-very-long-server-name.example-hosting.org'] : list;
        const mock = new MockTransport({
            storageStatus: params.get('storage') ?? undefined,
            ...(params.has('keyonly') ? { deviceKey: btoa('k'.repeat(32)), keyOnly: true } : {}),
            // `?storage=call&keyonly`: the messages closed on a split store the phone's keys open (with `?keyring=android`).
            ...(params.has('keyonly') && params.get('storage') === 'call' ? { mainKey: btoa('k'.repeat(32)) } : {}),
            // `?second`, `?third`: one or two more accounts beside the fixtures' own, for what only shows with several.
            accounts: params.has('fresh') ? [] : withLong(params.has('third')
                ? ['ann@another.im', 'test@sandbox.example', 'ryzhik@example.im']
                : params.has('second')
                  ? ['ann@another.im', 'test@sandbox.example']
                  : params.has('long')
                    ? ['ann@another.im']
                    : undefined),
            autoScript: !params.has('quiet'),
            // `?twins` (with `?second`): the second account has a few of the first's 1:1 chats too.
            ...(params.has('twins') || params.has('long') ? { twins: true } : {}),
            // `?uploads`: the backend uploads from a path, as in the apps, so
            // sent files leave copies (state/outbox.ts) and Media and
            // storage has its cache rows.
            ...(params.has('uploads') ? { hostUploads: true } : {}),
            // `?browser`: the backend is the browser build's, which has no
            // Telegram secret chats (the kinds menu says so).
            ...(params.has('browser') ? { browser: true } : {}),
            // `?offline`: no network from the start, the store's world alone, until `conn set_online 1`.
            ...(params.has('offline') ? { offline: true } : {}),
            // `?nativecalls`: `calls status` answered as the desktop app's webrtc backend does, so a call in an
            // engine without a peer connection offers the Camera and Share screen (off: Mute and Hang up, as before).
            ...(params.has('nativecalls') ? { nativeCalls: true } : {}),
            // `?sso`: an organisation's broker named (`sso_broker_url`), the page's own stand-in for it (main below).
            ...(params.has('sso') || params.has('storeplain')
                ? {
                      settings: {
                          ...(params.has('sso') ? { sso_broker_url: (await import('./protocol/mock/sso-broker.js')).MOCK_BROKER_URL } : {}),
                          ...(params.has('storeplain') ? { store_plain: '1' } : {}),
                      },
                  }
                : {}),
            // `?fail=module.method[:reason][,…]`: those requests refused as libtacky refuses them
            // (mock/fail.ts), e.g. `?fail=polls.send:forbidden,muc.invite`; `mock.fail` adds more later.
            ...(params.get('fail') ? { fail: params.get('fail')! } : {}),
            // `?found`: this start found the plaintext store where an encrypted one was (`storage <FoundPlaintext>`);
            // with `?storeplain` the user had turned database encryption off (`store_plain` 1), so the app asks.
            ...(params.has('found') ? { foundPlaintext: true } : {}),
        });
        // `?decrypt=fail`: turning database encryption off fails, the store left encrypted.
        if (params.get('decrypt') === 'fail') mock.decryptFailure = 'storage migration failed: no space left on device';
        // `?upgrade`: each account's store does its one-time index build at
        // start, four pieces, as an existing store's first open after an
        // update does (`storage <Upgrading>`); `?upgrade=hold` stays at the
        // second piece, for a screen that must not change under a check.
        if (params.has('upgrade')) mock.storeUpgrade = params.get('upgrade') === 'hold' ? 'hold' : 'run';
        // `?stagehold`: a tray's file put up ahead of Send (state/staging.ts)
        // stays half way, for the tile's ring; `?stagefail`: it fails.
        if (params.has('stagehold')) mock.stageHold = true;
        // `?enclobby`: the MUX service makes encrypted rooms (mux-0 §6.4), so New room asks.
        // By the mock itself: an import here made mux.ts a chunk of its own, run before the handlers it wraps.
        if (params.has('enclobby')) mock.encryptedLobbies();
        // `?plain`: a server with no gateway, no MUX service and no web apps, as a new one is by default.
        if (params.has('plain')) mock.plainServer();
        // `?uploadhold`: a file the backend uploads stays at 9%, for the ring's numbers.
        if (params.has('uploadhold')) mock.uploadHold = true;
        // `?albumhold`: an album the backend uploads stops with its first file up and its second half way.
        if (params.has('albumhold')) mock.albumHold = true;
        // `?latency=8`: every request answered 8 ms after the one before it, as a phone's backend on its one thread.
        if (params.get('latency')) mock.serialMs = Number(params.get('latency')) || 0;
        // `?reopened`: a page reloaded over a backend that ran on, whose first session's start is behind it.
        if (params.has('reopened')) mock.reopened = true;
        if (params.has('stagefail')) mock.stageFailure = 'file exceeds server limit (2097152 > 1048576)';
        // `?guestserver=noanon.example`: the guest page signs in there instead
        // of the web app's own server (guest-link.ts guestServer), for its
        // screens of a server without ANONYMOUS or a refused proof of work.
        if (params.get('guestserver')) (await import('./state/guest-link.js')).overrideGuestServer(params.get('guestserver')!);
        return mock;
    }
    // Under dist/web/tacky/, so the Emscripten output beside it keeps
    // its own names and stays a sibling; see worker/web/tacky-worker.js.
    // main.ts has started it already (backend-choice.ts).
    return new WorkerTransport(workerUrl());
}

/**
 * The clean stop, when the page goes for good: `Backend.stop` asks the
 * worker for `taco destroy` and one last store sync (`STOP_SCRIPT` in
 * worker/src/tacky.c) before it is killed. Nothing called it, so every
 * close or reload dropped the streams mid-sentence and lost the seconds
 * since the last sync. Best effort: a browser may
 * end the worker before it answers. A page kept in the back-forward cache
 * (`persisted`) is not going and keeps its backend.
 */
export function stopOnPageHide(win: Pick<Window, 'addEventListener'>, backend: Pick<Backend, 'stop'>): void {
    win.addEventListener('pagehide', (e: Event) => {
        if ((e as PageTransitionEvent).persisted) return;
        void backend.stop().catch(() => undefined);
    });
}

/**
 * The chat a clicked notice opened the app for, taken out of the address:
 * the fragment `#acc=…&chat=…`, or the query a worker of before 1.5 still
 * writes. It is not left in the address bar. The browser's own history keeps
 * the address the page was opened with, which no page can take out.
 *
 * Any page can link here with such an address, so it is no proof of a notice:
 * only a chat or contact the app has opens by it unasked
 * (`Notifications.activate`, `unknown`).
 */
export function takeNoticeChat(loc: Location = location, hist: History = history): { acc: string; chat: string } | null {
    const inHash = /^#(?:acc|chat)=/.test(loc.hash);
    const from = new URLSearchParams(inHash ? loc.hash.slice(1) : loc.search);
    const chat = from.get('chat');
    if (!chat) return null;
    const rest = new URLSearchParams(loc.search);
    if (!inHash) for (const k of ['acc', 'chat']) rest.delete(k);
    const search = rest.toString();
    linkTaken(loc);
    hist.replaceState(hist.state, '', `${loc.pathname}${search ? `?${search}` : ''}${inHash ? '' : loc.hash}`);
    return { acc: from.get('acc') ?? '', chat };
}

/** The `xmpp:` link of a chat as a notice names it: a room's asks to join. */
export function chatUri(chat: string): string {
    const room = chat.endsWith('?join');
    const bare = (room ? chat.slice(0, -'?join'.length) : chat).split('/')[0]!;
    const at = bare.lastIndexOf('@');
    return `xmpp:${at < 0 ? '' : `${encodeURIComponent(bare.slice(0, at))}@`}${encodeURIComponent(bare.slice(at + 1))}${room ? '?join' : ''}`;
}

export async function main(): Promise<void> {
    const noticed = takeNoticeChat();
    const params = new URLSearchParams(location.search);
    const transport = await pickTransport(params);
    bootPhase('transport');
    // The deployment's own servers (state/site.ts), a browser tab's alone; nothing below waits for them.
    if (transport instanceof WorkerTransport && !TauriTransport.available()) void site.ask();
    // The page's warnings and errors into the backend's log (console-sink.ts),
    // where its stderr is not this console: held until the backend is up.
    if (transport instanceof TauriTransport) forwardConsole();
    traceRequests(transport);
    // One of the desktop app's windows beside the main one (state/windows.ts):
    // its own block of request tokens, and the main window's duties left to it.
    const win = pageWindow(params);
    const beside = secondary(win);
    // A store a newer build wrote (this build installed over a newer one):
    // libtacky refuses it, and whichever request met the refusal, the
    // page says so instead of showing an empty list.
    onNewerStore(() => showNewerStore());
    const backend = new Backend(transport, { firstToken: firstToken(win.number) });
    stopOnPageHide(window, backend);
    const store = new Store(backend);
    // Encryption on by default: a plaintext store is encrypted at start with
    // this device's key, wherever it keeps one (state/storage.ts).
    installAutoEncrypt();
    // The mock with a stand-in for the desktop shell's key store
    // (`?keyring=linux`, `macos`, `windows`, `none`, …): the store is
    // encrypted at start with its key, as the desktop app's is; or for the
    // Android shell's Keystore (`?keyring=android`, `android-keystore`,
    // `android-nolock`), as the phone's is.
    if (!(transport instanceof TauriTransport || transport instanceof WorkerTransport) && params.has('keyring')) {
        const kind = params.get('keyring') ?? 'linux';
        if (kind.startsWith('android')) {
            // `?unlockfail=unlock:stuck` (any UnlockFailure word): the fingerprint's prompt fails so.
            // `?storage=call&keyonly`: the stand-in keeps the keys that store was made with.
            const kept = params.has('keyonly') && params.get('storage') === 'call' ? btoa('k'.repeat(32)) : '';
            let shell = mockDeviceUnlockShell(store, kind, params.get('unlockfail') ?? '', kept);
            // `?pin=none|set|bio` (with `pinwait`, `biofail`, `pinfail`): the app's PIN too, 123456 where one is set (mock/app-pin.ts).
            const pin = params.get('pin');
            if (pin) {
                const { withAppPin } = await import('./protocol/mock/app-pin.js');
                shell = withAppPin(shell, pin, { wait: Number(params.get('pinwait')) || 0, biofail: params.get('biofail') ?? '', pinfail: params.get('pinfail') ?? '' });
            }
            store.feature('storage', (s) => new StorageControl(s, shell));
        } else {
            const { load, os } = mockDesktopKeyShell(kind);
            desktopKey(store, load, os);
        }
    }
    // In the Tauri shell the page's uploads and downloads are Tacky's
    // (`http upload` / `http download`, over rustls with the account's
    // certificate answers); a browser tab's worker has no sockets and keeps
    // the page's own fetch.
    if (transport instanceof TauriTransport) routeHttpThroughBackend({ api: store.api, files: transport.files });
    // The wasm worker's own HTTP (OAuth's exchanges, a Megolm chat's
    // sealed files) is the page's fetch.
    if (transport instanceof WorkerTransport) serveWorkerHttp(backend, undefined, transport.files);
    installShellBack(store);
    if (TauriTransport.available() && !androidShell()) installWindowClose(store, tauriClose);
    // Defined early, since the Android shell may poke them at any time; what
    // they say before the backend is up waits for it (Backend.notify).
    installShellLiveness(store);
    // The messages lock with the device (state/device-lock.ts): this page
    // reloads when the shell closes their tier, and the gate asks again.
    deviceLock(store);
    // The Android app's native call surface (docs/android-calls.md): a
    // no-op everywhere else.
    installNativeCalls(store);
    installGroupCallShell(store);
    // The call tones (state/call-sounds.ts): the main window's alone; none
    // on Android, whose shell rings an incoming call and plays the caller's
    // ringback and busy tone itself (CallsShell's ToneGenerator).
    if (!beside) installCallSounds(store, { ring: !androidShell(), ringback: !androidShell() });
    // XEP-0352 from the page's visibility (and the desktop window's focus);
    // Android's shell says it itself, and a window beside the main one
    // leaves it to that one.
    if (!androidShell() && !beside) installCsiWatch(store, { desktop: TauriTransport.available() });
    // The desktop window's own word on being minimised or left
    // (state/window-attention.ts), each window's for itself: the chat on
    // screen and the notices read it beside the page's.
    if (TauriTransport.available() && !androidShell()) windowAttention.install(tauriAttentionShell());
    // Listening from the start: an invitation that arrives while the chat
    // list is not on screen waits for it rather than being lost.
    roomInvites(store);
    // Back from the provider's sign-in page in this same window (an
    // installed app, a blocked popup): the sign-in finishes on this load.
    if (!beside) void oauthSignIn(store).resume();
    // Accounts of a restored backup that wait for their route (state/route-hold.ts).
    // In every window: nothing goes out for them, whoever asks.
    const hold = routeHold(store);
    const accounts = accountsState(store);
    gateHttp((acc) => hold.waits(acc), (acc) => accounts.off(acc));
    if (!beside) hold.install();
    // A stranger's dropped messages (state/blocked-strangers.ts), likewise.
    blockedStrangers(store);
    // A room's CAPTCHA on our join (state/captcha.ts), from the start too;
    // its dialog in the main window alone, which hears the same events.
    captchas(store).prompts = !beside;
    // A room's refusal of an invitation of ours comes after the picker is gone.
    watchInviteRefusals(store);
    // And of a subject of ours, whatever is on screen by then.
    watchSubjectRefusals(store);
    // A room our join created and nobody configures is unlocked:
    // once, from the main window, which every window's events come to.
    if (!beside) watchCreatedRooms(store);
    // A room destroyed (or found gone at sign-in) is told once, whatever is
    // on screen then (state/destroyed-rooms.ts).
    destroyedRooms(store);
    // So is a kick or a ban (state/room-removals.ts).
    roomRemovals(store);
    roomRefusals(store);
    // A room that refuses the profile's nick for its characters (ejabberd's
    // stringprep) is joined again under a safe form of it (state/nick-fallback.ts).
    if (!beside) watchNickFallback(store);
    // The rooms followed by MUC/Sub (state/room-follow.ts): read in every
    // window, followed by themselves from the main one alone.
    if (beside) roomFollow(store);
    else {
        roomFollow(store).watch();
        watchMuxMentions(store);
        watchNamedChannels(store);
    }
    // Our own XEP-0319 idle time, sent with our presence (state/idle.ts).
    if (!beside) idleReport(store);
    useAvatars(store.avatars);
    // The network a contact on a gateway lives on, on their picture.
    useNetworkBadges(networkBadges(store));
    useTints(store.colors);
    // The workspace in front's appearance: its theme, accent, avatars' shape and wallpaper (state/workspace-appearance.ts).
    workspaceAppearance(store);
    // The UI's tint is the accent of the account in focus; the accounts' appearance and its public copy (state/account-appearance.ts).
    accountAppearance(store);
    const inTauri = TauriTransport.available();
    // A press on empty space keeps the caret in the field, and in the shells
    // a right-click nothing claims shows no webview menu; the desktop's
    // shows none outside a text field at all (views/empty-space.ts).
    installEmptySpace(document, { shell: inTauri, desktop: inTauri && !androidShell(), dev: import.meta.env.DEV });
    // A pinch never zooms the page (views/no-zoom.ts).
    installNoZoom(window);
    // Ctrl+Z and Ctrl+Shift+Z (Ctrl+Y) in a text field on Linux, where
    // WebKitGTK binds no key to undo (views/undo-keys.ts).
    if (inTauri || import.meta.env.VITE_MOCK === '1') installUndoKeys(window);
    // The mock as the Android app (`?android=<state>`): its push and
    // background rows; with a desktop's background settings (`?autostart`):
    // Settings' "Start with the system".
    const mockPage = !(transport instanceof TauriTransport || transport instanceof WorkerTransport);
    // Only a build that carries the mock has these stand-ins (a release drops the branches).
    const mockBuild = import.meta.env.DEV || import.meta.env.VITE_MOCK === '1';
    // The mock with a stand-in for the push channel (`?push=on`, `error`,
    // `hold`, `none`; `ask` and `denied` for the notices' permission),
    // where WebKitGTK has no PushManager: the account's push row in each
    // state it can show (mock/push-env.ts), the server's App Server listed
    // for all but `none`.
    if (mockBuild && mockPage && params.has('push')) {
        const { mockPushEnv } = await import('./protocol/mock/push-env.js');
        const mode = params.get('push') || 'on';
        store.feature('push', (st) => new Push(st, mockPushEnv(mode)));
        if (mode !== 'none') backend.notify('mock', 'pushService', {});
    }
    // The mock with the SSO broker in the page (`?sso`, `?sso=cancel`,
    // `?sso=hold`): the organisation's sign-in from the welcome screen to
    // the account and its profile setup, with no broker to leave for
    // (mock/sso-broker.ts mockSsoHost). Given before the store opens, which
    // makes the sign-in with the page's own host otherwise.
    if (mockBuild && mockPage && params.has('sso')) {
        const [{ ssoLogin }, { mockSsoHost }] = await Promise.all([import('./state/sso.js'), import('./protocol/mock/sso-broker.js')]);
        ssoLogin(store, mockSsoHost(params.get('sso') ?? ''));
    }
    const deliveryEnv =
        mockPage && params.has('android')
            ? mockAndroidDeliveryEnv(params.get('android') as MockAndroid)
            : mockPage && params.has('autostart')
              ? mockDesktopDeliveryEnv()
                : await platformDeliveryEnv(() => store.feature('push', (st) => new Push(st)));
    const activate = (acc: string, jid: string) => notifications?.activate(acc, jid);
    // The Android app shows notices through its shell (and its pushes come
    // the same way); the desktop shell through its own; a browser itself.
    const android = androidShell();
    // The desktop app's other windows (state/windows.ts): New window in the
    // account menu, and their focus for the notices below.
    if (inTauri && !android) {
        usePageWindows(tauriWindows, win);
        // A call in a window of its own (state/call-window.ts): the main
        // window makes and owns them, a window beside it brings one up.
        useCallWindows(store, tauriCallHost, !beside);
        // A call ringing at us has a notice of its own, with Answer and
        // Decline (state/call-notices.ts): the main window's, as its calls.
        if (!beside) useCallNotices(store, tauriCallNotices);
    }
    else if (!(transport instanceof TauriTransport || transport instanceof WorkerTransport) && params.has('windows')) {
        // The mock with a stand-in (`?windows`): the menu's entries, no window.
        const mock = mockPageWindows();
        usePageWindows(mock, win);
        Object.defineProperty(globalThis, '__openedWindows', { value: mock.opened, configurable: true });
    }
    useUndocked(store);
    // The app's own notice sound, and Settings' Sound switch for it: the
    // desktop app's, and the mock's desktop stand-in's (`?tray`).
    const sounds = (inTauri && !android) || (!(transport instanceof TauriTransport || transport instanceof WorkerTransport) && params.has('tray'));
    offerNoticeSound(sounds);
    // The notices are the main window's alone; a window beside it shows none.
    const notifications = beside
        ? null
        : store.feature(
              'notifications',
              (s) =>
                  new Notifications(
                      s,
                      android ? new AndroidNotifier(android, activate) : inTauri ? new TauriNotifier(
                                activate,
                                (acc, jid, text, row, named) => notifications?.reply(acc, jid, text, row, named),
                                (acc, jid, text, why) => notifications?.unsent(acc, jid, text, why),
                                (acc, jid, row, named) => notifications?.markRead(acc, jid, row, named),
                            ) : new WebNotifier(activate),
                      // Android's notices follow its activity; elsewhere none
                      // while the window has focus, or another of the app's.
                      android ? () => false : () => windowFocused() || otherWindowFocused(),
                      // The sound Settings chose (Notification sound) with each notice the desktop app
                      // shows (Settings, Notifications, Sound); Android's
                      // channel and a browser's notices sound as the system says.
                      // A message into the chat on screen while the window
                      // is in front plays the quieter one.
                      {
                          sound: sounds ? chosenNoticeSound(s) : null,
                          chatSound: sounds ? chatSound() : null,
                          // The chat on screen as libtacky was told it (interop #67).
                          screen: (acc, jid) => chatScreen(s).showingChat(acc, jid),
                          // What the pushes told of with this page away. Android's shell sees to its own (NoticeTold.kt).
                          told: pushTold(s, android ? null : inTauri ? tauriToldSource : mockPage ? null : browserToldSource()),
                      },
                  ),
          );
    if (notifications) {
        const screen = chatScreen(store);
        screen.subscribe(() => screen.shown && notifications.onScreen(screen.shown.acc, screen.shown.jid));
    }
    // A room's level and pin read back from its bookmark when another
    // client changes them (state/room-mirror.ts): the main window's alone.
    if (!beside) roomMirror(store).watch();
    // A room left on another device closes here too (state/room-left.ts).
    if (!beside) roomLeft(store).watch();
    // The chats left on one OMEMO version put back to auto, once per
    // account (state/omemo-mode-reset.ts): the main window's alone.
    if (!beside) installOmemoModeReset(store);
    // The chat on screen as Android closed the messages opens again once
    // they are open (the unlock, silent or through the fingerprint, the app
    // back in front; state/device-lock.ts KEEPS_CHAT).
    if (notifications) reopenLockChat(store, (acc, jid) => notifications.reopen(acc, jid));
    // The Mac's shell posts a message's notice itself while this page is
    // throttled behind a hidden window, worded and muted as the page would
    // (state/notice-shell.ts).
    if (notifications && inTauri && !android && macDesktop()) noticeShellSync(store, tauriNoticeShell);
    // The shell (Android's or the desktop's) keeps the mute list, so a push
    // for a muted chat stays quiet.
    if (!beside) shellMuteSync(store, muteShell(android, inTauri));
    // And each account's name, for a push that names no chat (issue #282).
    if (!beside) shellAccountNameSync(store, android);
    // The recent chats as Android's conversations and direct-share targets
    // (state/shell-shortcuts.ts, ChatShortcuts.kt).
    if (!beside) shellShortcutSync(store, android);
    // The desktop shell's tray (state/tray.ts): its unread badge, its status
    // menu, "Tray icon" and "Stay connected when closed". Not on
    // Android, whose shell has none.
    if (inTauri && !android) {
        useTrayShell(tauriTrayShell);
        trayOf(store);
        // The window's own title bar on Linux, the overlay on macOS
        // (state/window-frame.ts): asked before the shell is drawn, so the
        // header bars come up as one.
        useWindowShell(tauriWindowShell);
        windowFrame();
    } else if (!(transport instanceof TauriTransport || transport instanceof WorkerTransport) && params.has('tray')) {
        // The mock with a stand-in tray (`?tray`, or `?tray=none` for a
        // desktop that cannot show one), to work on the tray's settings
        // outside the desktop app; the WebKit smoke's screens use it.
        useTrayShell(() => mockTrayShell(params.get('tray') !== 'none'));
        trayOf(store);
    }
    if (!inTauri && !(transport instanceof TauriTransport || transport instanceof WorkerTransport) && params.has('frame')) {
        // The mock as the Linux desktop app's window (`?frame`): its own
        // title bar buttons and its rounded, shadowed frame, for the
        // README's desktop picture (tools/screenshots.py).
        useWindowShell(mockWindowShell);
        windowFrame();
    }
    let push: Push;
    if (inTauri) {
        // Push through the shell's UnifiedPush connector, when a distributor
        // runs: the desktop's over D-Bus, the Android app's Kotlin one.
        const env = await shellEnv();
        push = store.feature('push', (st) => new Push(st, env, beside));
    } else {
        registerServiceWorker(activate, params);
        push = pushOf(store);
    }
    // Whether a message will reach this device while the app is closed
    // (state/delivery.ts): assessed for this host, and asked about once,
    // after the first account connects, never before a sign-in.
    const delivery = store.feature('delivery', (st) => new Delivery(st, push, deliveryEnv));
    if (!beside) delivery.watchFirstRun();
    // The desktop's hide on close is the tray's "Stay connected when
    // closed", which acts only while the icon is shown: re-read whenever
    // the tray changes (a setting, a tray host coming or going).
    trayOf(store)?.subscribe(() => void delivery.refresh());
    // A file or a link dropped where nothing on the page takes it never
    // loads in the window; and in the desktop app on Linux, where WebKitGTK
    // gives the page no dropped file's contents, the shell takes the drop
    // and the chat view reads the files through it (state/file-drop.ts).
    if (inTauri && !android && shellTakesDrops(navigator.userAgent)) useShellDrops(tauriDrops);
    // A drop that adds files brings the window forward.
    if (inTauri && !android) useDropRaise(tauriDropRaise);
    installDropGuard(document);
    const shell = document.createElement('aim-app-shell');
    shell.store = store;
    document.body.textContent = '';
    document.body.append(shell);
    startMark('shell');
    bootPhase('shell');
    // Through at the store's first answer (`storage status`): the gate or
    // the chats are drawn from there, whatever they wait for next. Through
    // as well once the store says it is updating (`storage <Upgrading>`):
    // libtacky answers no status before that is done, which may take
    // minutes, and the gate says so (Backend.OPEN_TIMEOUT_MS); the watch
    // calling it a stall would reload the page under the update.
    const offReady = store.subscribe(() => {
        if (store.state.storageStatus !== '' || store.state.fatal || store.state.storageUpgrading) {
            bootReady();
            queueMicrotask(() => offReady());
        }
    });
    if (tracingStart) {
        const root = (el: Element | null | undefined) => el?.shadowRoot ?? null;
        watchStart({
            open: () => !store.state.storageBlocked && store.state.storageStatus !== '',
            listRows: () => root(root(shell)?.querySelector('aim-chat-list'))?.querySelectorAll('li').length ?? 0,
            chatRows: () => (store.state.openChat ? (root(root(shell)?.querySelector('aim-chat-view'))?.querySelectorAll('aim-message-row').length ?? 0) : 0),
            storage: () => store.state.storageStatus,
            connected: () => Object.values(store.state.connState).includes('connected'),
        });
        backend.on('message', 'CatchupDone', (a) => {
            if (a.jid === '') startSynced();
        });
    }
    // Its resize edges and drag listeners, where the page draws the title bar.
    installWindowFrame();
    // A link goes out of the app, never into its window: the shell's
    // opener, the Android app's intent, or a new tab (state/links.ts); an
    // xmpp: one is the deep link's.
    // A message's web address asks first (`data-ask`): it is the sender's
    // word where it leads.
    installLinkGuard(window, {
        shell: inTauri,
        open: platformOpener(),
        // On the account whose chat holds the link: the open chat is always the account in front's.
        onXmpp: (uri) => shell.followUri(uri, store.state.activeAccount),
        ask: (url) => askToOpen(store, url),
        // A Delta Chat invite, while an account has it on, and a Telegram link, while one is linked; else the browser's, as any link.
        takes: (url) => (!!parseMailInvite(url) && !!mailChats(store).account(store.state.activeAccount)) || telegramLinks(store).takes(url),
    });
    // Which accounts are linked to Telegram, and this app among those the
    // system offers for its links while one is (state/telegram-handler.ts).
    // The mock has no system to tell, but with `?tglinks` one that keeps what it was told on `window`.
    const told: boolean[] = [];
    if (mockBuild && mockPage && params.has('tglinks')) (window as unknown as { __tgLinks: boolean[] }).__tgLinks = told;
    const mockLinks = params.has('tglinks') ? { available: async () => true, set: async (on: boolean) => void told.push(on) } : null;
    useLinkSystem(mockBuild && mockPage ? mockLinks : linkSystem(inTauri && !android, android));
    telegramHandler(store);
    if (!beside) {
        telegramLinked(store).watch();
        telegramHandler(store).watch();
    }
    // An xmpp: or tg: link the system opened the app with goes the same way.
    // The main window's alone.
    if (!beside) installOsLinks({ tauri: inTauri && !android ? tauriOsLinks : null, android }, (uri) => shell.followUri(uri));
    // A text field menu's Insert Emoji: the app's own picker (WebKitGTK's
    // entry replaced by the Linux shell), in every page window.
    if (inTauri && !android) installInsertEmoji(store, windowListen);
    // What another app shares from its share sheet: the Android app's alone (state/share-in.ts).
    if (!beside && android) installShareIn(store, android);
    // A tray's picture edited in the phone's own editor (state/picture-edit.ts).
    if (!beside && android) installPictureEdit(store, android);
    // The mock as a shell whose backend dials for itself (`?sockets`): the
    // account's connection route and its certificate answers, which only
    // the desktop and Android shells have (state/route.ts routesByBrowser,
    // state/certificates.ts), test `__TAURI_INTERNALS__`, so a stand-in
    // for it is set here, after every choice above was taken for the page
    // it is. Its `invoke` refuses each command, so what else now asks the
    // shell (the title's badge, the log's file) fails as it would in a
    // shell without that command, with a warning; its keyring too, which
    // the store then asks about, unless `?keyring` stands in for it.
    if (mockBuild && mockPage && params.has('sockets') && !('__TAURI_INTERNALS__' in globalThis)) {
        const refuse = (cmd: string) => Promise.reject(new Error(`the mock's ?sockets stands in for no shell command (${cmd})`));
        Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {
            value: { invoke: refuse, transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } } },
            configurable: true,
        });
    }

    await backend.start();
    startMark('backend');
    bootPhase('backend');
    // The page engine's own online/offline, read once the backend is up: an
    // offline start (a gap after an unlock, a handover, Doze) is said to it
    // then, never into a boot still under way.
    if (!beside && pageWatchesNetwork(android)) installNetworkWatch(store);
    // `(N) another.im`: the tab's title, the desktop window's, and the
    // shell's launcher badge (state/unread.ts).
    installWindowTitle(unreadTotal(store));

    /*
     * Verbose output, because "it is doing nothing" and "it is doing something
     * that fails quietly" look identical from here.
     *
     * `?log=debug` turns the backend's own log up before anything connects, so
     * the session negotiation and every stanza in and out land in the page's
     * console -- Emscripten forwards the worker's stderr there. The levels are
     * `verbose`, `debug`, `info`, `warning` (the default), `error`, `fatal` and
     * `none`.
     *
     * `window.anotherim` is the same switch from the console, for a tab that is
     * already open and already misbehaving:
     *
     *     anotherim.log('debug')                 // everything
     *     anotherim.log('debug', 'taco.client')  // one subtree
     *     anotherim.log('warning')               // back to quiet
     */
    const asked = params.get('log');
    if (asked) store.api.logSetLevel(asked);

    /*
     * The page's own traces (`trace.ts`), which the backend's log cannot cover:
     * attachments, uploads and the transport all run here.
     *
     * Pointed at `logWrite` so a line leaves by the same stderr as the
     * backend's, which is the only way to read one out of the desktop shell --
     * a release webview with no devtools and no query string to carry
     * `?trace=`. That is also why the level is asked for rather than assumed:
     * started as `anotherim --debug-level 3`, nothing in the page knows the
     * backend is verbose unless it enquires, and turning both halves up with
     * one flag is the whole point.
     */
    traceSink((level, text, obj) => store.api.logWrite(level, text, obj));
    // The start's phases so far, and where the previous start stopped
    // (boot-watch.ts); the previous page's last heartbeat (long-tasks.ts):
    // whatever the topics, at their levels.
    bootSink((level, text, obj) => store.api.logWrite(level, text, obj));
    reportPreviousBeat((level, text, obj) => store.api.logWrite(level, text, obj));
    consoleSink((level, text) => store.api.logWrite(level, text, 'frontend.console'));
    // A hosted app's console and network (state/webapp-log.ts), while Enable logging is on.
    webappLogSink((level, line) => store.api.logWrite(level, line, 'frontend.webapp'), () => preferences(store).logToFile);
    // The start's timeline (startup-trace.ts) at `warning`, which the default log keeps.
    startSink((line) => store.api.logWrite('warning', line, 'frontend.start'));
    const traceAsked = params.get('trace');
    if (traceAsked !== null) {
        traceTopics(traceAsked);
    } else {
        // Not waited for: the store's first request goes out beside it, and
        // the backend answers in order, so the traces are on before the
        // store hears anything back -- the backend's own start is what the
        // first answer waits for, and the store's no longer waits behind it
        // for a round trip of its own. A refusal is not a reason to fail to
        // start: a libtacky that installs its log module only once the
        // store is open refuses it this early, so it is asked again then
        // (`traceFromLevel`).
        traceFromLevel(store);
    }
    // Long tasks into the log with what the page was doing, while tracing is on (long-tasks.ts).
    watchLongTasks();

    Object.defineProperty(globalThis, 'anotherim', {
        value: {
            log: (level: string, obj?: string) => store.api.logSetLevel(level, obj),
            level: (obj?: string) => store.api.logGetLevel(obj),
            trace: (spec: string) => traceTopics(spec),
            store,
            backend,
        },
        writable: true,
        configurable: true,
    });

    bootPhase('traces');

    // A window beside the main one opens on the account it was opened for.
    await store.begin(win.acc);
    startMark('begun');
    bootReady();

    // Opened from a notification with no window left to raise: the service
    // worker names the chat in the fragment (push/sw.ts, `focusChat`).
    if (noticed) notifications?.activate(noticed.acc, noticed.chat, (jid) => shell.followUri(chatUri(jid)));
}

/**
 * Every trace topic on when the backend's log is at `debug` or `verbose`
 * (`anotherim --debug-level debug` turns both halves up). Asked now, and if
 * refused (the log module not there before the store opens), once more when
 * the store opens; a second refusal is said in the console, which reaches
 * the log where that works (console-sink.ts).
 */
export function traceFromLevel(store: Store): void {
    const take = (level: string): void => {
        if (/^(debug|verbose)$/.test(level)) traceTopics('all');
    };
    store.api.logGetLevel().then(take, (first: unknown) => {
        console.debug('anotherim: log get_level refused before the store opened, asked again once it does', first);
        let off: (() => void) | null = null;
        let done = false;
        off = onStoreOpen((opened) => {
            if (done || opened !== store) return;
            done = true;
            // Run at once for a store already open, before `off` is assigned.
            queueMicrotask(() => off?.());
            store.api.logGetLevel().then(take, (err: unknown) => {
                console.warn('anotherim: log get_level refused, tracing follows no level', err);
            });
        });
    });
}

/**
 * The service worker, for installing as an app and for push. Only where one
 * can run: a secure context, a real origin -- not the Tauri window, whose
 * custom scheme WebKitGTK gives no workers -- and not the mock-backed dev
 * page unless asked, so `make dev` does not leave a worker caching it.
 */
function registerServiceWorker(activate: (acc: string, jid: string) => void, params: URLSearchParams): void {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
        const d = e.data as { type?: string; acc?: string; jid?: string } | null;
        if (d?.type === 'anotherim:open-chat') activate(d.acc ?? '', d.jid ?? '');
    });
    if (import.meta.env.DEV && !params.has('sw')) return;
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err: unknown) => {
        console.warn('anotherim: the service worker did not register', err);
    });
}
