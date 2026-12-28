# Delivery: will a message reach this device while the app is closed?

The user, 2026-10-01: "on the first run, we should check push notifications
support or ask to run in background, otherwise messages may not come." An
XMPP client only hears about a message while it is connected, and a
connection needs a process. On a phone that process is gone minutes after
the app leaves the screen; on a desktop it is gone when the window is
closed; in a browser it is gone with the tab. Push ([docs/push.md](push.md))
is the way around that -- the server wakes the device -- but it needs a
push service on the account's server and, outside a browser, a UnifiedPush
distributor on the device, and neither is a given. So the client now says
what is the case, once, and offers the fix this platform has.

## The assessment

`ui/src/state/delivery.ts`, `assess()`: pure, from the push controller's
state (`push.ts`), the account list and the shell's word, to one of four
paths.

| path | meaning |
|---|---|
| `push` | every account's registration with its push service is on: the server wakes this device for each message |
| `background` | nothing wakes the app, but it keeps running out of sight and so stays connected |
| `none` | messages arrive only while the app is open |
| `pending` | a registration is still being made (or there is no account yet); nothing warns about a state a second from changing |

Per platform:

- **Android** (`androidDeliveryEnv`): `push` when there is a way --
  Google push or a UnifiedPush distributor (`pushStatus().available`,
  PushRegistration.pick; [docs/push.md](push.md)) -- push is on, and every
  account is `on`. Else `background` when the foreground "connected"
  service is wanted (`backgroundStatus().service`); the answer is *shaky*
  -- it warns -- while the app is not exempt from battery optimisation
  (`exempt`), since Doze then still cuts the socket. Else `none`.
  POST_NOTIFICATIONS is read from the bridge, not from the push state
  (which says `unsupported` with no way of push, whatever the permission):
  without it neither a push nor the running app can show anything, and the
  assessment warns whatever the path.
- **Desktop** (`desktopDeliveryEnv`): `push` when a distributor is on the
  session bus (`unifiedpush_status().available`) and every account is on;
  else `background` when the shell's `hide_on_close` is set and acts
  (`hide_on_close_available`: the tray icon is shown); else `none`.
  The shell shows its own notices, so no permission enters.
- **Browser** (`browserDeliveryEnv`): `push` when the page has a
  PushManager in a secure context, the Notification permission is granted,
  push is on and every account is on; `none` otherwise, with the reason
  (`unsupported`, `denied`, `off`, `no-service`, `error`).

`pushProblem` names why push is not the path (`no-distributor`,
`unsupported`, `denied`, `off`, `no-service`, `error`), `failing` the
accounts it is not on for, `detail` the first failure's words. `warn` is
what Settings, Notifications reads: `none`, a shaky
`background`, or notices not allowed.

## Push and staying connected, two choices (the owner, 2026-12-07, 2026-12-24)

Settings, Notifications on Android always has two switches, apart:
**Use push** and **Stay connected in the background**. Any of the four
combinations is allowed, and neither turns the other.

- **A new install**: push on where there is a way, staying connected off.
  With no way of push (`no-distributor`) the reader is asked once, "Stay
  connected in the background?" (`Delivery.confirmStay`, in the first-run
  step's place; then the system's battery dialog where not exempt). The
  answer is the shell's (`backgroundStatus().stay`, `setStayConnected`).
  No: no service and no warning, the line "Messages arrive only while
  another.im is open.", and the switch. The switch turned off while push is
  there answers nothing, so the question comes should the push go one day.
- **Push off** (`Delivery.setPush`, `Push.disable`): every account's
  registration withdrawn (`remove_target`), the push app's registration
  dropped and FCM's token deleted (`pushUnregister`), and the choice kept
  twice -- the page's `anotherim.push` and the shell's `push_route` `off`
  (`PushServiceImpl.isOff`, the bridge's `pushOff` and `pushSetOff`), so a
  page whose storage is cleared still reads it off. While off nothing
  registers by itself: `Push.register` returns at once in the apps, the
  shell's `register` answers `OFF`, a new endpoint or FCM token is not
  declared (`moved`, `fcmToken`), the kept targets are cleared and the
  retry chain ends (PushTargetsRetryWorker). The assessment says `pushOff`,
  `pushProblem` `off`; with the service off too the path is `none`, without
  a warning or a question.
- **Both on**: a push that comes while the service's session holds the
  connection starts no second backend (`PushServiceImpl.deliver`): its
  notice goes up, the session is told to look (`conn network_changed`, once
  a minute, under a short wake lock) and what it then tells of the same
  message, by its ids, is that same notice (`BothWaysTest`).
- **A vendor's battery manager** (Huawei, Honor, Xiaomi, OPPO, realme,
  OnePlus, vivo; forge #277) closes background apps past Android's own
  exemption. While messages rest on the connection (staying connected on,
  push off or not there) one line says so, its button opening the vendor's
  autostart screen, or the app's page in the system's settings where the
  phone has none (`VendorAutostart.kt`), with a link to that vendor's page
  on dontkillmyapp.com. No app can read whether autostart is allowed, so
  the line goes once its button was pressed.

| state | under "Use push" |
|---|---|
| Google push, or one distributor | "Push through" and its name |
| several ways | "Push through" with Change: Google push, each distributor |
| several distributors, none in use, no Google push | the pick, asked for |
| no way | the switch dead, "No push service on this phone", "Install a push app" |
| Google push only offered | the switch off, naming what Google sees; turning it on takes it |
| the push app removed, or a move from a chat app's distributor | one line that says so |

On Linux with a distributor Settings has the same **Push** switch
(the desktop's push is UnifiedPush over D-Bus, Linux only); Windows
and macOS have no push, only "Stay connected when closed" (System).
A browser's push was off until its own switch already
("Push through …"), and is unchanged.

## The first run

`Delivery.watchFirstRun()` (wired in `boot.ts`): after the first account
connects -- never before, so nothing stands in the way of a sign-in --
and once the registration that connect started has settled (at most ten
seconds), the step opens once per device (`anotherim.delivery.seen` in
localStorage) as the sheet `delivery` with `firstRun`.

`ui/src/views/delivery-sheet.ts`, "Will messages reach you?": a card with
the verdict in one line, then this platform's cards.

| platform, case | what it shows |
|---|---|
| Android, no way of push | the dead "Use push" with a link to [unifiedpush.org's distributors](https://unifiedpush.org/users/distributors/); **Stay connected in the background** -- asks POST_NOTIFICATIONS where missing, turns the "connected" service on, and opens the system's own battery dialog (ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS; nothing is faked, the answer is read back on resume). With the service on: a switch to turn it off, and "Ask the system again" while not exempt |
| Android, a way of push, server has no push service / registration failed | "Use push" and its way, which account and why, Retry, and the background switch |
| Android, a way of push, notifications not allowed | **Allow notifications**: the permission prompt, then the registration |
| Android, push on, notifications refused | the permission card alone |
| Desktop, no distributor | the explanation and the link; **Stay connected when closed** (close hides the window to the tray; the tray's own setting, which can be turned on only while the tray icon is shown -- otherwise closing quits) and **Start with the system** (XDG autostart on Linux, the `Run` key on Windows; on macOS a note that it is not available yet) |
| Desktop, distributor with a problem | as Android's second row, with the two switches |
| Browser, no PushManager / not https | messages arrive only while the tab is open; the desktop or Android app can do better |
| Browser, blocked | allow them in the site settings |
| Browser, not turned on | **Turn on notifications**: the prompt inside the click, then the registration |
| Browser, server has no push service / failed | says so, Retry |

The one button is **Later** on a first run with something to fix, **Done**
otherwise; neither changes anything.

## Settings, Notifications

The warning is there alone (no banner over the chat list since
2026-11-29): while `warn`, a row of the **Notifications** card says
"Messages may not arrive while another.im is closed." with the verdict
as its subtitle and **Fix…** (the same sheet), on every platform; the
Notifications row in the settings' list wears a warning triangle
meanwhile. The assessment is recomputed on every start and on every
change of the push state, the store (accounts), and the shell's
background status (`__anotherBackgroundChanged` on Android after the
exemption dialog), and listeners hear only when the answer changed.

## The Android background path

`ConnectedService.kt`, the rules in `Background.kt` (plain JVM, tested in
`BackgroundTest.kt`), the bridge in MainActivity.kt
(`backgroundStatus`, `requestBatteryExemption`, `setConnectedService`).

- **Why a foreground service.** The Tauri activity starts the Rust backend
  in its own process; the page and the XMPP stream live there. Once the
  activity is out of sight the system reclaims the process within minutes
  unless something keeps it: a foreground service does, at the price of an
  ongoing notice ("another.im is connected", channel `connection`,
  IMPORTANCE_LOW, silent). The live session's notices keep coming through
  the bridge while the page runs; but in the background the WebView may
  be paused, frozen or reloaded before it hears a message, so while the
  activity is out of sight the shell posts each `notify <Notify>` itself
  from the backend's frame (`LiveNotices.kt`; docs/push.md, "The live
  session out of sight"), and a telling of the same message by the page
  neither rings again nor puts back a notice swiped away.
- **Type `specialUse`** (`FOREGROUND_SERVICE_SPECIAL_USE`, the manifest's
  `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`: "Keeps the XMPP connection open so
  messages arrive without a push distributor"). The two types the rules for
  API 34+ offer first do not fit: `dataSync` is for a bounded transfer and
  Android 15 stops it after six hours in a day, which a connection held
  open would hit every day; `remoteMessaging` is for carrying messages
  between the user's own devices (a phone relaying to a watch), not for
  receiving them. A persistent stream is neither, which is what
  `specialUse` is for, and what Conversations declares for the same
  service. An app store may ask for the justification; the subtype is it.
- **The exemption.** `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and the
  system's dialog. Without it Doze suspends the app's network in
  maintenance windows and the stream dies between them; with it the socket
  is left alone. Stores restrict the permission to apps whose core function
  needs it; a messenger without push is the textbook case.
- **Starting.** From the activity -- the user's tap, and each `onResume`
  while the choice is on and the service is not up
  (`ConnectedService.onResume`) -- and, since the shell audit of
  2026-11-02 (android-5), without it: after a reboot and after an update
  of the app (`BootReceiver`, `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`,
  both exempt from the background start ban; `specialUse` is not among the
  types Android 15 forbids a boot receiver to start), and when the system
  restarts the sticky service after killing the process
  (`Background.goesOn`). With no activity there is no backend in the
  process, so the service runs the headless backend's session itself
  (`HeadlessSession`, the loop a push's run uses, held open until the
  service stops: `Background.held`), and the activity's setup adopts it
  when the app is opened. The store opens as far as this device may open
  it alone: a split store to the call tier only, where messages arrive
  sealed and are told by the sealed notices, whose tap opens the app to
  unlock. A session that cannot go on (the store shut to this device, no
  enabled account) stops the service rather than announce a connection
  that is not there; the next opening of the app starts it again. A
  restart refused by the system (not exempt from battery optimisation,
  so no foreground start from the background) stops it the same way.
- **The keepalive alarm** (`KeepaliveReceiver`, android-6). A foreground
  service keeps the process, not the CPU: in Doze, and in plain
  screen-off suspend, libtacky's own keepalive timer (90 s) does not fire,
  and a mobile carrier's NAT that drops an idle flow after 5-30 minutes
  leaves a dead socket that nobody notices until the screen goes on. While
  the service runs, an inexact `AlarmManager.setAndAllowWhileIdle`
  (`ELAPSED_REALTIME_WAKEUP`) fires about every 15 minutes
  (`Background.KEEPALIVE_MS`; in Doze the system allows such an alarm at
  most once per 9-15 minutes and may batch it into its own window), takes
  a partial wake lock of at most 15 s (`KEEPALIVE_WAKE_MS`, released by
  its timeout) and sends `conn network_changed`: a live stream is asked
  for an `<r/>` or pinged, and redialled when the answer does not come
  within its grace; a waiting reconnect dials at once. No exact alarm, no
  `SCHEDULE_EXACT_ALARM`, nothing held between pokes; when NetworkWatch
  knows there is no network the poke is skipped and the next one set.
- **Battery.** More than push, less than polling; the sheet says so and
  puts the distributor first. The keepalive costs one radio wake-up per
  quarter hour at most (a few hundred bytes each way); a delivered message
  costs what it did before. A dead link is now noticed within that
  window instead of at the next screen-on.

## The desktop: a changed network

The Wi-Fi given up for a cable, a VPN on or off: the stream's old socket
says nothing of it for up to a minute. The shell hears it from the system
(`src-tauri/src/net_change_watch.rs`: rtnetlink on Linux, the Flatpak too;
the IP Helper's notifications on Windows; the dynamic store on macOS) and
sends `conn network_changed` once per change, about 0.3 s after the last of
its events: a live stream is asked for an answer and kept if it gives one, a
waiting one dials. What counts (`net_change.rs`) is the way out (interface,
gateway, own address) and the way to the servers this process is connected
to; the bridges of containers and other people's tunnels do not. The routing
table is asked, nothing is sent and no name looked up. The loss of the
network is left to the page's `offline`, as before; its return is said.

## The desktop background path

`src-tauri/src/background.rs`, behind `background_status` and
`background_set`, two settings:

- `hide_on_close`: the tray's "Stay connected when closed" (`tray.rs`,
  `tray.json`) under its old name. Closing the main window hides it, and the
  app goes on connected and announcing through `notify.rs`, only while the
  tray icon is shown ("Show icon in the tray", on by default where the
  system has a tray; `hide_on_close_available` says so); otherwise the close
  quits the app, backend and all (`tray_logic::TrayState::close_action`), so
  it is never left running unseen with no icon to bring it back. The window
  comes back from the tray, a notice's click (`notify::listen` shows it) or
  launching the app again, which the single-instance plugin turns into a
  show of the one window. An old `background.json` `hide_on_close` or
  `tray.json` `close_to_tray` that was on carries over once. In the Flatpak
  on a desktop with no tray host (GNOME without the AppIndicator
  extension), the XDG Background portal stands in for the icon
  (`background_portal.rs`, linux-8): turning the setting on asks
  `RequestBackground`, and once allowed the desktop lists the app among
  its background apps (GNOME's quick settings), from where it is reopened
  or quit, which counts as shown; `hide_on_close_where` says `tray` or
  `background` and the sheet words it so. Outside the Flatpak there is no
  such list for the app (GNOME's is of sandboxed apps), so it still quits.
  On Windows and Linux it is on until the person turns it off
  (`tray_logic::stay_connected`; the user, 2026-11-16: the tray agent
  rather than a push service there), while the icon is shown; `tray.json`
  keeps it only once chosen. Where only the Background portal could keep
  the app, it stays off until turned on, as before; macOS is unchanged.
- `autostart`: an XDG autostart entry, `~/.config/autostart/
  im.another.messenger.desktop` (`im.another.messenger.profile-NAME.desktop`
  and `--profile NAME` in the command for a profile), `Exec=<launcher>
  --background`, the launcher being the AppImage itself (`$APPIMAGE`, not
  its `/tmp/.mount_*` mount), else the launcher on `PATH` that resolves to
  this binary (a package's `/usr/bin/anotherim`), else this binary
  (`autostart_entry.rs`). Read back from the file system, so an entry
  removed by hand reads as off, and one whose program is gone (the AppImage
  moved or deleted) reads as on and `autostart_stale`, which the sheet says
  under the switch; turning it off and on writes it afresh. On Linux outside a
  Flatpak; in the Flatpak, whose home is the sandbox's, the Background
  portal writes the entry on the host (`autostart: true`, `anotherim
  --background [--profile NAME]` in the sandbox), and the setting is what
  the portal last answered. On Windows it is the
  value `im.another.messenger` (`.profile-NAME` under a profile) under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, `"<this exe>"
  --background [--profile NAME]` (`autostart_run.rs`); it reads as on only
  while it names this exe (a portable copy moved elsewhere reads as off)
  and Task Manager's Startup tab has not turned it off
  (`...\Explorer\StartupApproved\Run`, whose word the switch clears).
  On macOS 13 and later it is the app's own login item (SMAppService,
  `login_item.rs`); macOS 11 and 12 report `autostart_available: false`
  and the sheet says to add it by hand.
- `autostart` is kept in `background.json` beside `unifiedpush.json` in
  the app's config directory, once set. It is off until the person turns
  it on, on every platform (the owner, 2026-11-25): no start writes an
  entry or a `Run` value, nor asks the Background portal for one, by
  itself, whatever the tray. On Windows the installer's "Start with
  Windows" box is unticked unless the app already starts with Windows;
  left unticked it leaves the `AutostartOff` mark under
  `HKCU\Software\im.another.messenger`, which the app takes as the
  setting turned off. An entry already there (the person's, or one the
  0.9 betas wrote by default, which reads the same) is kept. A start
  points an entry whose program is gone at this copy (an AppImage moved,
  a portable copy moved whose old exe is gone; `background::at_start`).
  A start at login with no icon to show shows the window, and closing it
  then quits.
- `--background`: the window hidden at start, and shown again once the
  tray's state is known unless closing would hide it too (the icon shown,
  "Stay connected when closed" on); unlike `--unifiedpush`, which makes no
  window and no backend until a notice is clicked, and leaves once its
  notices are gone.

## What is tested, and what is not

- `ui/test/delivery.test.ts`: the rule per platform as a table; the
  controller's first-run gate (shown once after the first connect, waits
  for the registration, ten-second cap, never on a device that has seen
  it); the Android flow (notifications, then the service, then the dialog;
  the status change after it); the desktop settings; the warning on Settings, Notifications (its row,
  Fix opening the sheet with Done, the triangle in the list); the sheet in
  each platform's main case.
- `BackgroundTest.kt`: the status JSON, the resume rule, the exemption
  rule, the restart rule, the service type's value.
- `autostart_entry.rs` tests (`make test-shell`): the launcher (the
  AppImage, the PATH link, the binary), the file name and command per
  profile, quoting and reading back the program, the stale entry;
  `background.rs`: the settings' JSON; `app_tests.rs` the commands on the
  real app, a stale entry included; `autostart_run.rs`: the Windows value's
  name and command line, and its reading back (another exe, the Startup
  tab's word). The registry calls themselves have not run on Windows.
- **Not tested on a device.** No phone was at hand: whether the WebView
  keeps running the page while the activity is backgrounded under the
  service (wry does not pause it; the live notices depend on that),
  whether `startForeground` with `specialUse` is accepted on API 34/35
  hardware, the exemption dialog's round trip, and the system's behaviour
  over hours. Likewise no desktop session with a distributor met the
  D-Bus connector, and the autostart entry was not tried through a login.

## Strings

Everything the sheet and the warning say is in the catalogues
(`make i18n-check STRICT=1` passes). The Android service's notice is
English only, as the shell's other notices are (ShellNotifications.kt).
