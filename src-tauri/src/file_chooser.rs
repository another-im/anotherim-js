//! The filters of a file picker a page opens (`<input type=file accept>`)
//! under WebKitGTK, which the shell builds itself (app.rs
//! `own_file_chooser`).
//!
//! WebKitGTK's own picker filters by the MIME types of `accept` alone and
//! drops its suffixes, and offers that one filter and nothing else. A type
//! the system does not know hides every file: a stock shared-mime-info has
//! no `application/webxdc+zip`, so the "App…" picker listed no .xdc at all
//! (issue #244). Here a type known to be a suffix's gets that suffix's glob
//! beside it, upper case too, and an "every file" filter follows whatever
//! the page asked, so a picker can never be left with nothing to choose.
//! A pick is checked after all the same (an app by libtacky's reader).

/// A suffix a page's MIME type stands for where the system may not know it.
const SUFFIXES: &[(&str, &str)] = &[("application/webxdc+zip", "xdc")];

/// One filter of the picker, in the order offered (the first is chosen).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    /// Its name in the picker's list: its globs or its types, no words.
    pub name: String,
    pub mime_types: Vec<String>,
    pub patterns: Vec<String>,
}

/// The name of the filter that lets every file through.
pub const EVERY_FILE: &str = "*";

/// The filters for the MIME types the page's `accept` gives (WebKitGTK's
/// `webkit_file_chooser_request_get_mime_types`): none for none (every file
/// shown, as WebKitGTK does), else what was asked and then every file.
pub fn filters(mime_types: &[String]) -> Vec<Filter> {
    let mime_types: Vec<String> = mime_types.iter().map(|m| m.trim().to_ascii_lowercase()).filter(|m| !m.is_empty()).fold(Vec::new(), |mut v, m| {
        if !v.contains(&m) {
            v.push(m);
        }
        v
    });
    if mime_types.is_empty() {
        return Vec::new();
    }
    let suffixes: Vec<&str> = mime_types.iter().filter_map(|m| SUFFIXES.iter().find(|(t, _)| t == m).map(|(_, s)| *s)).collect();
    let mut patterns = Vec::new();
    for s in &suffixes {
        // The plain glob for a picker that knows no classes (a portal's).
        for p in [format!("*.{s}"), any_case_glob(s)] {
            if !patterns.contains(&p) {
                patterns.push(p);
            }
        }
    }
    let name = if suffixes.is_empty() {
        mime_types.join(", ")
    } else {
        suffixes.iter().map(|s| format!("*.{s}")).collect::<Vec<_>>().join(", ")
    };
    vec![
        Filter { name, mime_types, patterns },
        Filter { name: EVERY_FILE.to_owned(), mime_types: Vec::new(), patterns: vec!["*".to_owned()] },
    ]
}

/// `*.xdc` in any case, as a glob GTK's filter takes: `*.[xX][dD][cC]`.
pub fn any_case_glob(suffix: &str) -> String {
    let mut out = String::from("*.");
    for c in suffix.chars() {
        let (lo, up) = (c.to_ascii_lowercase(), c.to_ascii_uppercase());
        if lo == up {
            out.push(c);
        } else {
            out.push('[');
            out.push(lo);
            out.push(up);
            out.push(']');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn an_app_picker_finds_a_xdc_by_its_name_and_can_show_every_file() {
        // APP_ACCEPT (ui/src/state/apps.ts): `.xdc` is dropped by WebKitGTK,
        // the type is all it hands over.
        let f = filters(&s(&["application/webxdc+zip"]));
        assert_eq!(f.len(), 2);
        assert_eq!(f[0].name, "*.xdc");
        assert_eq!(f[0].mime_types, s(&["application/webxdc+zip"]));
        assert_eq!(f[0].patterns, s(&["*.xdc", "*.[xX][dD][cC]"]));
        assert_eq!(f[1], Filter { name: "*".into(), mime_types: vec![], patterns: s(&["*"]) });
    }

    #[test]
    fn the_android_list_keeps_its_zip_types_and_gets_the_glob_once() {
        let f = filters(&s(&["application/webxdc+zip", "application/zip", "APPLICATION/WEBXDC+ZIP", " application/zip "]));
        assert_eq!(f[0].mime_types, s(&["application/webxdc+zip", "application/zip"]));
        assert_eq!(f[0].patterns, s(&["*.xdc", "*.[xX][dD][cC]"]));
        assert_eq!(f[1].name, EVERY_FILE);
    }

    #[test]
    fn other_types_stay_types_with_every_file_after_them() {
        // An app's importFiles naming a type the system may not know.
        let f = filters(&s(&["image/*", "application/x-unknown"]));
        assert_eq!(f[0].name, "image/*, application/x-unknown");
        assert!(f[0].patterns.is_empty());
        assert_eq!(f[1].patterns, s(&["*"]));
    }

    #[test]
    fn no_types_no_filter() {
        assert!(filters(&[]).is_empty());
        assert!(filters(&s(&["", "  "])).is_empty());
    }

    #[test]
    fn a_glob_in_any_case() {
        assert_eq!(any_case_glob("xdc"), "*.[xX][dD][cC]");
        assert_eq!(any_case_glob("mp4"), "*.[mM][pP]4");
    }
}
