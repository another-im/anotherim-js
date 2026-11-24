//! Linux's tray icon as the app's own StatusNotifierItem (ksni over zbus),
//! in place of libayatana-appindicator under tauri's tray-icon, which
//! answers the host's `Activate` with nothing and reports no clicks, so
//! every click opened the menu (lane TR's report, 2026-11-24). Here the
//! host's left click (`Activate`) shows or hides the window and the right
//! click opens the item's menu (com.canonical.dbusmenu), on KDE Plasma, the
//! GNOME AppIndicator extension, XFCE's and the other SNI hosts alike.
//!
//! - Registered with `assume_sni_available`: a start before the panel
//!   (the session's autostart before plasmashell) finds no
//!   StatusNotifierWatcher, keeps the item and registers it when one
//!   appears; a watcher restarting gets it again (ksni follows the
//!   watcher's `NameOwnerChanged`).
//! - Its bus name: `org.kde.StatusNotifierItem-<pid>-<n>`, else the
//!   connection's unique name; the Flatpak goes straight to the unique
//!   name, so it needs no `--own-name` (`tray_logic::sni_name_attempts`).
//! - Hidden ("Show icon in the tray" off) is the item's `Passive` status,
//!   as libayatana's was.
//! - When no item can be put on the bus at all (no session bus, a watcher
//!   that refuses it), or `ANOTHERIM_TRAY_APPINDICATOR` is set, `tray.rs`
//!   builds tauri's AppIndicator icon instead, as before.
//!
//! Its callbacks run on ksni's thread and only post to the main thread:
//! the app's calls into the item (`Handle::update`) wait on that thread.

use ksni::blocking::{Handle, TrayMethods};
use ksni::menu::{StandardItem, SubMenu};
use tauri::AppHandle;

use crate::tray_logic::{self, Labels, MenuAction};

/// The environment variable that keeps the AppIndicator icon (a desktop
/// whose host mishandles the app's own item, and the fallback's test).
pub const FORCE_APPINDICATOR: &str = "ANOTHERIM_TRAY_APPINDICATOR";

/// The item as the host reads it.
pub struct Item {
    app: AppHandle,
    /// The menu's words (`tray_labels`).
    pub labels: Labels,
    /// The Show / Hide item's word for the window as it is.
    pub toggle: String,
    pub icon: Vec<ksni::Icon>,
    /// "Show icon in the tray": `Active`, else `Passive`.
    pub shown: bool,
}

/// The picture as the item carries it: `size` square RGBA made ARGB32.
pub fn picture(rgba: &[u8], size: u32) -> Vec<ksni::Icon> {
    vec![ksni::Icon { width: size as i32, height: size as i32, data: tray_logic::argb32(rgba) }]
}

impl ksni::Tray for Item {
    fn id(&self) -> String {
        tray_logic::SNI_ID.into()
    }

    fn title(&self) -> String {
        "another.im".into()
    }

    fn status(&self) -> ksni::Status {
        if self.shown { ksni::Status::Active } else { ksni::Status::Passive }
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        self.icon.clone()
    }

    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip { title: "another.im".into(), ..Default::default() }
    }

    /// The host's left click: the window shown or hidden, with the
    /// activation token the host provided for it (Wayland gives the focus
    /// only with one).
    fn activate(&mut self, _x: i32, _y: i32) {
        crate::tray::icon_clicked(&self.app, tray_logic::IconClick::Activate, ksni::current_xdg_activation_token());
    }

    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        fn item(word: &str, action: MenuAction) -> ksni::MenuItem<Item> {
            StandardItem { label: tray_logic::dbusmenu_text(word), activate: Box::new(move |t: &mut Item| crate::tray::menu_picked(&t.app, action)), ..Default::default() }.into()
        }
        let l = &self.labels;
        let statuses = tray_logic::STATUSES.iter().zip([&l.online, &l.away, &l.dnd, &l.offline]).map(|(s, word)| item(word, MenuAction::Status(*s))).collect();
        vec![
            item(&self.toggle, MenuAction::Toggle),
            SubMenu { label: tray_logic::dbusmenu_text(&l.status), submenu: statuses, ..Default::default() }.into(),
            ksni::MenuItem::Separator,
            item(&l.quit, MenuAction::Quit),
        ]
    }

    /// The watcher gone, or refusing the item: kept, and registered again
    /// when a watcher next appears.
    fn watcher_offline(&self, reason: ksni::OfflineReason) -> bool {
        match reason {
            // None yet (a start before the panel, GNOME without the
            // extension): the usual case, not worth a line.
            ksni::OfflineReason::Error(ksni::Error::Watcher(zbus::fdo::Error::ServiceUnknown(_))) | ksni::OfflineReason::No => {}
            ksni::OfflineReason::Error(err) => eprintln!("anotherim: the tray item waits for a StatusNotifierWatcher: {err}"),
            _ => {}
        }
        true
    }
}

/// The item put on the session bus, or None when it cannot be (the caller
/// then builds the AppIndicator icon).
pub fn spawn(app: &AppHandle, labels: &Labels, toggle: &str, rgba: &[u8], size: u32, shown: bool) -> Option<Handle<Item>> {
    if std::env::var_os(FORCE_APPINDICATOR).is_some() {
        return None;
    }
    for &own_name in tray_logic::sni_name_attempts(crate::portal::in_flatpak()) {
        let item = Item { app: app.clone(), labels: labels.clone(), toggle: toggle.to_owned(), icon: picture(rgba, size), shown };
        match item.disable_dbus_name(!own_name).assume_sni_available(true).spawn() {
            Ok(handle) => return Some(handle),
            Err(err) => eprintln!("anotherim: no tray item under {}: {err}", if own_name { "its own bus name" } else { "the connection's name" }),
        }
    }
    None
}
