//! What the push connector's notices told of (unifiedpush.rs), one row a
//! message, until the page has said so to libtacky (`notify told`,
//! ui/src/state/push-told.ts): a message told once does not ring again as
//! the app opens. Plain `std`, tested alone under `make test-shell`. The
//! browser's twin is ui/src/push/told.ts, Android's NoticeTold.kt.
//!
//! Kept in `push-told.tsv` in the app's data directory, since the process a
//! push starts may be gone before the app opens: `acc<TAB>chat<TAB>id<TAB>
//! t<TAB>count<TAB>at`, oldest first.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The most rows kept, the oldest going first.
pub const MAX: usize = 1000;

/// How long a row is kept for an app that is not opened (ms).
pub const KEPT_MS: i64 = 30 * 24 * 3600 * 1000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub acc: String,
    /// The push's sender: a contact's or a room's bare JID, `room/nick` for a private message.
    pub chat: String,
    /// The message's archive id, else its own; "" where the push named none.
    pub id: String,
    /// The push's server time (ms), 0 for none.
    pub t: u64,
    pub count: u32,
    /// When it was shown (ms).
    pub at: i64,
}

impl Row {
    /// A push that comes twice is one row (push/told.ts `toldRow`).
    pub fn key(&self) -> String {
        if self.id.is_empty() { format!("{}\n{}\n@{}", self.acc, self.chat, self.t) } else { format!("{}\n{}\n{}", self.acc, self.chat, self.id) }
    }
}

/// `rows` with `row` as the newest, the ones past their time or over the bound gone.
pub fn add(rows: &mut Vec<Row>, row: Row) {
    // What a line of the file cannot carry is not kept: it rings again, once.
    if [&row.acc, &row.chat, &row.id].iter().any(|f| f.chars().any(char::is_control)) || (row.id.is_empty() && row.t == 0) {
        return;
    }
    let (key, now) = (row.key(), row.at);
    rows.retain(|r| r.key() != key && now - r.at < KEPT_MS);
    rows.push(row);
    let over = rows.len().saturating_sub(MAX);
    rows.drain(..over);
}

pub fn to_text(rows: &[Row]) -> String {
    rows.iter().map(|r| format!("{}\t{}\t{}\t{}\t{}\t{}\n", r.acc, r.chat, r.id, r.t, r.count, r.at)).collect()
}

/// The rows in a file's text; a line that does not read is skipped.
pub fn from_text(text: &str) -> Vec<Row> {
    text.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split('\t').collect();
            let [acc, chat, id, t, count, at] = f.as_slice() else { return None };
            Some(Row { acc: (*acc).into(), chat: (*chat).into(), id: (*id).into(), t: t.parse().ok()?, count: count.parse().ok()?, at: at.parse().ok()? })
        })
        .collect()
}

type Save = fn(&Path, &[u8]) -> std::io::Result<()>;

/// The rows, and where they are kept.
pub struct PushTold {
    path: PathBuf,
    save: Save,
    rows: Mutex<Vec<Row>>,
}

impl PushTold {
    pub fn load(path: PathBuf, save: Save) -> Self {
        let rows = std::fs::read_to_string(&path).map(|t| from_text(&t)).unwrap_or_default();
        Self { path, save, rows: Mutex::new(rows) }
    }

    pub fn rows(&self) -> Vec<Row> {
        self.rows.lock().map(|r| r.clone()).unwrap_or_default()
    }

    fn change(&self, f: impl FnOnce(&mut Vec<Row>)) {
        let Ok(mut rows) = self.rows.lock() else { return };
        let was = rows.clone();
        f(&mut rows);
        if *rows != was {
            if let Err(e) = (self.save)(&self.path, to_text(&rows).as_bytes()) {
                eprintln!("anotherim: {}: {e}", self.path.display());
            }
        }
    }

    pub fn shown(&self, row: Row) {
        self.change(|rows| add(rows, row));
    }

    /// `acc`'s rows go, "" for all (its case aside: a push names it as the server keeps it).
    pub fn forget(&self, acc: &str) {
        self.change(|rows| rows.retain(|r| !acc.is_empty() && !r.acc.eq_ignore_ascii_case(acc)));
    }

    /// The page told libtacky of these (`Row::key`).
    pub fn done(&self, keys: &[String]) {
        self.change(|rows| rows.retain(|r| !keys.contains(&r.key())));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(chat: &str, id: &str, t: u64, at: i64) -> Row {
        Row { acc: "ann@another.im".into(), chat: chat.into(), id: id.into(), t, count: 1, at }
    }

    #[test]
    fn each_message_is_kept_once_over_a_restart_until_the_page_has_told() {
        let dir = std::env::temp_dir().join(format!("push-told-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("push-told.tsv");
        let save: Save = |p, b| std::fs::write(p, b);
        let told = PushTold::load(path.clone(), save);
        told.shown(row("bob@another.im", "A1", 5, 10));
        told.shown(row("room@muc.another.im/Mira K", "A2", 6, 11));
        told.shown(row("bob@another.im", "A1", 5, 12));
        told.shown(row("bob@another.im", "", 7, 13));
        let mut other = row("eve@another.im", "B1", 5, 14);
        other.acc = "Bob@another.im".into();
        told.shown(other);
        told.forget("bob@another.im");
        let again = PushTold::load(path.clone(), save);
        assert_eq!(again.rows(), told.rows());
        assert_eq!(again.rows().iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["A2", "A1", ""]);
        again.done(&["ann@another.im\nbob@another.im\nA1".into(), "ann@another.im\nbob@another.im\n@7".into()]);
        assert_eq!(PushTold::load(path, save).rows(), [row("room@muc.another.im/Mira K", "A2", 6, 11)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_old_go_and_what_a_line_cannot_hold_is_not_kept() {
        let mut rows = vec![row("a@x", "old", 1, 0)];
        add(&mut rows, row("a@x", "tab\there", 1, KEPT_MS));
        add(&mut rows, row("a@x", "", 0, KEPT_MS));
        assert_eq!(rows.len(), 1);
        for i in 0..=MAX {
            add(&mut rows, row("a@x", &format!("m{i}"), 1, KEPT_MS));
        }
        assert_eq!((rows.len(), rows[0].id.as_str()), (MAX, "m1"));
        assert_eq!(from_text("junk\na@x\tb@x\tid\tno\t1\t1\n"), []);
    }
}
