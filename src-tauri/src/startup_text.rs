//! What the Windows shell says in a message box when it cannot start
//! (log_windows.rs): before any page is up, so in the shell's own words,
//! in the five languages the app ships (en, ru, uk, et, es), picked by the
//! user's Windows display language and English otherwise.
//!
//! Plain `std`, tested under `make test-shell`.

/// Microsoft's Evergreen bootstrapper for the WebView2 runtime: the
/// download its documentation gives for apps to point at.
pub const WEBVIEW2_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

/// The app's language for a Windows LANGID (GetUserDefaultUILanguage):
/// its primary language, the low ten bits.
pub fn lang(langid: u16) -> &'static str {
    match langid & 0x3ff {
        0x19 => "ru",
        0x22 => "uk",
        0x25 => "et",
        0x0a => "es",
        _ => "en",
    }
}

/// The title and text for a missing WebView2 runtime; the box asks Yes / No.
pub fn webview2_missing(lang: &str) -> (&'static str, String) {
    let (title, text) = match lang {
        "ru" => (
            "another.im не может запуститься",
            "Чтобы показать окно, another.im нужна среда Microsoft Edge WebView2, а на этом компьютере её нет.\n\nСкачать установщик с сайта Microsoft? Запустите его, затем снова запустите another.im.",
        ),
        "uk" => (
            "another.im не може запуститися",
            "Щоб показати вікно, another.im потрібне середовище Microsoft Edge WebView2, а на цьому комп'ютері його немає.\n\nЗавантажити інсталятор із сайту Microsoft? Запустіть його, потім знову запустіть another.im.",
        ),
        "et" => (
            "another.im ei saa käivituda",
            "another.im vajab akna näitamiseks Microsoft Edge WebView2 käituskeskkonda, kuid selles arvutis seda pole.\n\nKas laadida paigaldaja Microsofti saidilt alla? Käivita see ja seejärel käivita another.im uuesti.",
        ),
        "es" => (
            "another.im no puede iniciarse",
            "another.im necesita Microsoft Edge WebView2 Runtime para mostrar su ventana, y este equipo no lo tiene.\n\n¿Descargar el instalador desde el sitio de Microsoft? Ejecútalo y vuelve a iniciar another.im.",
        ),
        _ => (
            "another.im cannot start",
            "another.im needs the Microsoft Edge WebView2 Runtime to show its window, and this computer does not have it.\n\nDownload the installer from Microsoft now? Run it, then start another.im again.",
        ),
    };
    (title, format!("{text}\n\n{WEBVIEW2_URL}"))
}

/// The title and text when the app failed to start for another reason:
/// the error, and where the log is.
pub fn start_failed(lang: &str, error: &str, log_dir: &str) -> (&'static str, String) {
    match lang {
        "ru" => ("another.im не может запуститься", format!("Не удалось запустить another.im:\n\n{error}\n\nЖурнал находится в {log_dir}.")),
        "uk" => ("another.im не може запуститися", format!("Не вдалося запустити another.im:\n\n{error}\n\nЖурнал лежить у {log_dir}.")),
        "et" => ("another.im ei saa käivituda", format!("another.im ei saanud käivituda:\n\n{error}\n\nLogi on kaustas {log_dir}.")),
        "es" => ("another.im no puede iniciarse", format!("another.im no pudo iniciarse:\n\n{error}\n\nEl registro está en {log_dir}.")),
        _ => ("another.im cannot start", format!("another.im could not start:\n\n{error}\n\nThe log is in {log_dir}.")),
    }
}

/// The title and text when the uninstaller could not delete all it was
/// asked to: `what`, a line each.
pub fn data_left(lang: &str, what: &str) -> (&'static str, String) {
    let text = match lang {
        "ru" => "Удалено не всё. Осталось:",
        "uk" => "Видалено не все. Залишилося:",
        "et" => "Kõike ei kustutatud. Alles jäi:",
        "es" => "No se borró todo. Queda:",
        _ => "Not everything was deleted. Left:",
    };
    ("another.im", format!("{text}\n\n{what}"))
}

/// The title and text when the store is another running instance's
/// (store_lock.rs).
pub fn already_running(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "ru" => ("another.im", "another.im с этим профилем уже запущен. Ищите его в области уведомлений."),
        "uk" => ("another.im", "another.im із цим профілем уже запущено. Шукайте його в області сповіщень."),
        "et" => ("another.im", "another.im selle profiiliga juba töötab. Otsi seda teavitusalalt."),
        "es" => ("another.im", "another.im ya está abierto con este perfil. Búscalo en la bandeja del sistema."),
        _ => ("another.im", "another.im is already running with this profile. Look for it in the tray."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_language_is_the_display_languages_primary_one() {
        assert_eq!(lang(0x0419), "ru");
        assert_eq!(lang(0x0422), "uk");
        assert_eq!(lang(0x0425), "et");
        assert_eq!(lang(0x0c0a), "es", "Spain's modern sort");
        assert_eq!(lang(0x080a), "es", "Mexico");
        assert_eq!(lang(0x0409), "en");
        assert_eq!(lang(0x0407), "en", "German: English");
        assert_eq!(lang(0), "en");
    }

    #[test]
    fn every_language_says_it_and_gives_the_link() {
        for l in ["en", "ru", "uk", "et", "es", "de"] {
            let (title, text) = webview2_missing(l);
            assert!(title.contains("another.im"), "{l}");
            assert!(text.contains("WebView2") && text.ends_with(WEBVIEW2_URL), "{l}: {text}");
            let (title, text) = start_failed(l, "the boom", r"C:\x\logs");
            assert!(title.contains("another.im"), "{l}");
            assert!(text.contains("the boom") && text.contains(r"C:\x\logs"), "{l}: {text}");
            assert!(already_running(l).1.starts_with("another.im"), "{l}");
            assert!(data_left(l, r"C:\x").1.ends_with(r"C:\x"), "{l}");
        }
        assert_ne!(webview2_missing("ru").1, webview2_missing("en").1);
    }
}
