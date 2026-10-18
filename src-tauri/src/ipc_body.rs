//! The bytes of a file the page hands the shell (`files.rs`'s `file_put`,
//! `file_keep` and `file_save`): plain `std`, tested alone under `make
//! test-shell` like `open.rs`.
//!
//! The page sends a `Uint8Array`, and what arrives depends on the platform.
//! On the desktops Tauri's IPC is a custom protocol and the body is raw
//! (`InvokeBody::Raw`). Android's webview cannot read a request body, so
//! there Tauri posts a JSON message instead and the array becomes a JSON
//! array of numbers (`InvokeBody::Json`). `files.rs` used to take a JSON body
//! as no bytes at all, so every file sent from the Android app was empty.
//!
//! Both shapes are read here; anything else is refused rather than written
//! as an empty file. The page also says how many bytes it sent (`x-size`),
//! and the body must have exactly that many: an empty file is written only
//! when the page said so (`x-size: 0`), never because the bytes went missing
//! on the way.
//!
//! The file's name comes in `x-name`, percent-encoded by the page
//! (`encodeURIComponent`, ui/src/protocol/tauri-transport.ts): a header is
//! ISO-8859-1 to the webview's `fetch`, which threw on a Cyrillic name before
//! the request was made, and visible ASCII to the shell's `to_str` (#23).

/// A request body as `files.rs` sees it, Tauri's types left out.
#[derive(Debug, PartialEq, Eq)]
pub enum Body {
    /// `InvokeBody::Raw`.
    Raw(Vec<u8>),
    /// `InvokeBody::Json` holding an array: each element as an unsigned
    /// integer, `None` for one that is not.
    Numbers(Vec<Option<u64>>),
    /// `InvokeBody::Json` holding anything else, by its JSON kind.
    Other(&'static str),
}

/// The file's bytes out of `body`, checked against `size` (the `x-size`
/// header, when the page sent one).
pub fn bytes(body: Body, size: Option<&str>) -> Result<Vec<u8>, String> {
    let bytes = match body {
        Body::Raw(bytes) => bytes,
        Body::Numbers(numbers) => numbers
            .into_iter()
            .enumerate()
            .map(|(i, n)| match n {
                Some(n) if n <= u8::MAX as u64 => Ok(n as u8),
                _ => Err(format!("body byte {i} is not a number from 0 to 255")),
            })
            .collect::<Result<Vec<u8>, String>>()?,
        Body::Other(kind) => return Err(format!("body is a JSON {kind}, not bytes")),
    };
    match size {
        Some(size) => {
            let want: usize = size.trim().parse().map_err(|_| format!("x-size {size:?} is not a byte count"))?;
            if bytes.len() != want {
                return Err(format!("body has {} bytes, x-size says {want}", bytes.len()));
            }
        }
        None if bytes.is_empty() => return Err("body is empty and x-size does not say the file is".into()),
        None => {}
    }
    Ok(bytes)
}

/// The file's name out of the `x-name` header: `%XX` decoded as UTF-8; a
/// malformed escape or bytes that are not UTF-8 refused.
pub fn name(header: &str) -> Result<String, String> {
    let bad = || format!("x-name {header:?} is not a percent-encoded name");
    let b = header.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).ok_or_else(bad)?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| bad())?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| bad())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_raw_body_is_its_bytes() {
        assert_eq!(bytes(Body::Raw(vec![0, 1, 255]), None), Ok(vec![0, 1, 255]));
        assert_eq!(bytes(Body::Raw(vec![0, 1, 255]), Some("3")), Ok(vec![0, 1, 255]));
    }

    #[test]
    fn a_json_array_of_numbers_is_its_bytes_as_android_sends_them() {
        let body = Body::Numbers(vec![Some(0), Some(72), Some(255)]);
        assert_eq!(bytes(body, Some("3")), Ok(vec![0, 72, 255]));
        assert_eq!(bytes(Body::Numbers(vec![Some(7)]), None), Ok(vec![7]));
    }

    #[test]
    fn an_array_with_a_number_over_255_is_refused() {
        let err = bytes(Body::Numbers(vec![Some(1), Some(256)]), None).unwrap_err();
        assert!(err.contains("byte 1"), "{err}");
    }

    #[test]
    fn an_array_with_something_other_than_an_unsigned_integer_is_refused() {
        assert!(bytes(Body::Numbers(vec![Some(1), None, Some(3)]), None).is_err());
    }

    #[test]
    fn any_other_json_is_refused_and_named() {
        for kind in ["null", "string", "object", "number", "boolean"] {
            let err = bytes(Body::Other(kind), None).unwrap_err();
            assert!(err.contains(kind), "{err}");
            assert!(bytes(Body::Other(kind), Some("0")).is_err());
        }
    }

    #[test]
    fn an_empty_body_is_refused_unless_x_size_says_the_file_is_empty() {
        assert!(bytes(Body::Raw(vec![]), None).is_err());
        assert!(bytes(Body::Numbers(vec![]), None).is_err());
        assert_eq!(bytes(Body::Raw(vec![]), Some("0")), Ok(vec![]));
        assert_eq!(bytes(Body::Numbers(vec![]), Some("0")), Ok(vec![]));
    }

    #[test]
    fn a_body_of_another_length_than_x_size_is_refused() {
        assert!(bytes(Body::Raw(vec![]), Some("5")).is_err());
        assert!(bytes(Body::Raw(vec![1, 2]), Some("1")).is_err());
        assert!(bytes(Body::Numbers(vec![Some(1)]), Some("2")).is_err());
    }

    #[test]
    fn an_x_size_that_is_not_a_count_is_refused() {
        for size in ["", "-1", "two", "1.0"] {
            assert!(bytes(Body::Raw(vec![1]), Some(size)).is_err(), "{size:?}");
        }
    }

    #[test]
    fn a_name_comes_back_as_the_page_encoded_it() {
        // encodeURIComponent of each, as the page sends them.
        assert_eq!(name("a.txt").unwrap(), "a.txt");
        assert_eq!(name("%D0%9E%D1%82%D1%87%D1%91%D1%82.pdf").unwrap(), "Отчёт.pdf");
        assert_eq!(name("%F0%9F%90%88%20cat.png").unwrap(), "🐈 cat.png");
        assert_eq!(name("a%22b%22%3B%20c%3D'd'.txt").unwrap(), "a\"b\"; c='d'.txt");
        assert_eq!(name("100%25.txt").unwrap(), "100%.txt");
    }

    #[test]
    fn a_name_that_is_not_percent_encoded_utf8_is_refused() {
        for bad in ["%", "%4", "%zz.txt", "%FF.txt", "%D0"] {
            assert!(name(bad).is_err(), "{bad:?}");
        }
    }
}
