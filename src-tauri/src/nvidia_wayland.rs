//! NVIDIA's explicit sync off under Wayland, before GTK and WebKit start.
//!
//! On a Wayland session with NVIDIA's driver, WebKitGTK's page dies at its
//! first frame with "Error 71 (Protocol error) dispatching to Wayland
//! display" (seen 2026-10-18 on driver 615.71.09, the Flatpak's GNOME
//! runtime). `__NV_DISABLE_EXPLICIT_SYNC=1` starts it, and keeps the GPU
//! drawing; `WEBKIT_DISABLE_DMABUF_RENDERER=1` only left an invisible window.
//! The variable is set for this process (and so the web process it spawns)
//! when the session is Wayland, GTK is not sent to X11, the driver is
//! NVIDIA's and nobody set the variable already.

const VAR: &str = "__NV_DISABLE_EXPLICIT_SYNC";

/// Whether to set the variable, from what the environment says.
fn wanted(wayland_display: Option<&str>, gdk_backend: Option<&str>, already: bool, nvidia: bool) -> bool {
    let wayland = wayland_display.is_some_and(|d| !d.is_empty());
    let x11 = gdk_backend.is_some_and(|b| b.split(',').next().is_some_and(|first| first.trim() == "x11"));
    wayland && !x11 && !already && nvidia
}

/// Sets the variable when `wanted`; returns whether it did. Called first
/// thing in `app::run`, before any other thread exists.
pub fn apply() -> bool {
    let wayland = std::env::var("WAYLAND_DISPLAY").ok();
    let gdk = std::env::var("GDK_BACKEND").ok();
    let already = std::env::var_os(VAR).is_some();
    // The proprietary and the open kernel module both make this file; it is
    // in a Flatpak's /proc too.
    let nvidia = std::path::Path::new("/proc/driver/nvidia/version").exists();
    if !wanted(wayland.as_deref(), gdk.as_deref(), already, nvidia) {
        return false;
    }
    // SAFETY: called before the window, the backend or any other thread exists.
    unsafe { std::env::set_var(VAR, "1") };
    true
}

#[cfg(test)]
mod tests {
    use super::wanted;

    #[test]
    fn set_on_wayland_with_nvidia_only() {
        assert!(wanted(Some("wayland-0"), None, false, true));
        assert!(!wanted(Some("wayland-0"), None, false, false), "not without NVIDIA");
        assert!(!wanted(None, None, false, true), "not on X11");
        assert!(!wanted(Some(""), None, false, true), "an empty display is none");
    }

    #[test]
    fn left_alone_when_said_otherwise() {
        assert!(!wanted(Some("wayland-0"), None, true, true), "the user's own value wins");
        assert!(!wanted(Some("wayland-0"), Some("x11"), false, true), "GTK sent to XWayland");
        assert!(!wanted(Some("wayland-0"), Some("x11,wayland"), false, true));
        assert!(wanted(Some("wayland-0"), Some("wayland,x11"), false, true));
    }
}
