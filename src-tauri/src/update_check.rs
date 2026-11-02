//! The desktop app's update check (macos-18, then windows-9 for Windows and
//! Linux): the plain-std half of update.rs, tested alone under `make
//! test-shell`.
//!
//! A dmg, setup.exe or AppImage user never learnt that a new version
//! existed. Once a day, a minute after start, the shell asks the forge's
//! releases API (through libtacky's `http request`, the shell having no HTTP
//! client of its own) for the releases of the app, takes the newest final
//! one of the 0.x line, and tells the page when it is newer than the running
//! version; Settings, About then says so with a link to the release page,
//! and with the way this build is updated (`how`). A check only: nothing is
//! downloaded or installed (no self-update), and nothing is sent but the
//! request itself.

/// The app's releases on the forge, newest first.
pub const RELEASES_API: &str = "https://dev.another.im/api/v1/repos/another-im/anotherim-js/releases?limit=20";
/// The releases' page, when a release names none of its own.
pub const RELEASES_PAGE: &str = "https://dev.another.im/another-im/anotherim-js/releases";
/// How often the forge is asked: once a day.
pub const EVERY_MS: i64 = 24 * 60 * 60 * 1000;
/// How long after start the first check waits (the backend up, the start's
/// own work done).
pub const FIRST_DELAY_SECS: u64 = 60;
/// The line checked: another.im 0.x.
pub const LINE_MAJOR: u64 = 0;

/// A version as `major.minor.patch`, from `v0.7.20` or `0.7.20`; None for
/// anything else, a pre-release (`0.8.0-beta1`) included.
pub fn version(tag: &str) -> Option<(u64, u64, u64)> {
    let t = tag.trim();
    let t = t.strip_prefix('v').unwrap_or(t);
    let mut parts = t.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Whether `latest` is a newer version than `current`. A `current` that
/// does not read (a development build's) is never told of an update.
pub fn newer(current: &str, latest: &str) -> bool {
    match (version(current), version(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

/// Whether a check is due: never made, a day or more ago, or a clock that
/// went back.
pub fn due(last: Option<i64>, now: i64) -> bool {
    match last {
        Some(t) => now < t || now - t >= EVERY_MS,
        None => true,
    }
}

/// How a build of this kind (app.rs `build_kind`) gets a newer version:
/// `"download"` from the release page (the dmg, setup.exe or portable zip,
/// AppImage, Flatpak bundle), or `"packages"` through the system's own
/// package manager (a distribution's or the AUR's build, which is not ours
/// to replace by hand). The page words its About line after it; the link is
/// the release page either way, for the notes.
pub fn how(kind: &str) -> &'static str {
    match kind {
        "linux" => "packages",
        _ => "download",
    }
}

/// One release as the forge lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    pub tag: String,
    pub draft: bool,
    pub prerelease: bool,
    /// Its page, "" for none.
    pub url: String,
}

/// The newest final release of the line, if any.
pub fn pick(releases: &[Release]) -> Option<&Release> {
    releases
        .iter()
        .filter(|r| !r.draft && !r.prerelease)
        .filter_map(|r| version(&r.tag).filter(|v| v.0 == LINE_MAJOR).map(|v| (v, r)))
        .max_by_key(|(v, _)| *v)
        .map(|(_, r)| r)
}

/// What is kept between starts: when the forge was last asked and what it
/// said, one tab-separated line.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Kept {
    pub checked: i64,
    pub latest: String,
    pub url: String,
}

pub fn kept_text(k: &Kept) -> String {
    format!("{}\t{}\t{}\n", k.checked, k.latest.replace(['\t', '\n'], " "), k.url.replace(['\t', '\n'], " "))
}

pub fn kept_from(text: &str) -> Option<Kept> {
    let mut f = text.lines().next()?.split('\t');
    let checked = f.next()?.parse().ok()?;
    Some(Kept { checked, latest: f.next().unwrap_or("").to_owned(), url: f.next().unwrap_or("").to_owned() })
}

/// The page to send the person to: the release's own, else the list. Only
/// the forge's own https pages.
pub fn page_for(url: &str) -> String {
    if url.starts_with("https://dev.another.im/") { url.to_owned() } else { RELEASES_PAGE.to_owned() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, draft: bool, prerelease: bool) -> Release {
        Release { tag: tag.into(), draft, prerelease, url: format!("https://dev.another.im/another-im/anotherim-js/releases/tag/{tag}") }
    }

    #[test]
    fn versions_read_with_or_without_the_v() {
        assert_eq!(version("v0.7.20"), Some((0, 7, 20)));
        assert_eq!(version("0.7.20"), Some((0, 7, 20)));
        assert_eq!(version("0.7"), Some((0, 7, 0)));
        assert_eq!(version("0.8.0-beta1"), None);
        assert_eq!(version("v1.1.21"), Some((1, 1, 21)));
        assert_eq!(version("0.7.20.1"), None);
        assert_eq!(version("dev"), None);
    }

    #[test]
    fn newer_compares_numbers_not_text() {
        assert!(newer("0.7.9", "0.7.10"));
        assert!(newer("0.7.20", "v0.8.0"));
        assert!(!newer("0.7.20", "0.7.20"));
        assert!(!newer("0.7.21", "0.7.20"));
        assert!(!newer("0.7.20-dev", "0.7.21"));
        assert!(!newer("0.7.20", "garbage"));
    }

    #[test]
    fn a_check_is_due_once_a_day() {
        assert!(due(None, 5));
        assert!(!due(Some(1_000), 1_000 + EVERY_MS - 1));
        assert!(due(Some(1_000), 1_000 + EVERY_MS));
        // A clock set back does not stop the checks for good.
        assert!(due(Some(10_000), 5_000));
    }

    #[test]
    fn the_newest_final_release_of_the_line_is_taken() {
        let list = vec![
            rel("v0.8.0-beta1", false, true),
            rel("v0.8.0", true, false),
            rel("v0.7.9", false, false),
            rel("v0.7.21", false, false),
            rel("v1.1.21", false, false),
            rel("v0.7.20", false, false),
            rel("notes", false, false),
        ];
        assert_eq!(pick(&list).map(|r| r.tag.as_str()), Some("v0.7.21"));
        assert_eq!(pick(&[rel("v0.8.0", false, true)]), None);
        assert_eq!(pick(&[]), None);
    }

    #[test]
    fn what_is_kept_reads_back() {
        let k = Kept { checked: 1_762_000_000_000, latest: "v0.7.21".into(), url: "https://dev.another.im/x".into() };
        assert_eq!(kept_from(&kept_text(&k)), Some(k));
        assert_eq!(kept_from("garbage"), None);
        assert_eq!(kept_from(""), None);
        assert_eq!(kept_from("5"), Some(Kept { checked: 5, ..Kept::default() }));
    }

    #[test]
    fn each_build_kind_is_told_how_to_update() {
        for kind in ["windows", "macos", "appimage", "flatpak"] {
            assert_eq!(how(kind), "download", "{kind}");
        }
        assert_eq!(how("linux"), "packages");
        // A kind this file does not know yet is pointed at the release page.
        assert_eq!(how("something-new"), "download");
    }

    #[test]
    fn only_the_forges_pages_are_opened() {
        assert_eq!(page_for("https://dev.another.im/another-im/anotherim-js/releases/tag/v0.7.21"), "https://dev.another.im/another-im/anotherim-js/releases/tag/v0.7.21");
        assert_eq!(page_for("https://evil.example/x"), RELEASES_PAGE);
        assert_eq!(page_for(""), RELEASES_PAGE);
    }
}
