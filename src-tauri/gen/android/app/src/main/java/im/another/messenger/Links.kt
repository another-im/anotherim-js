package im.another.messenger

/**
 * The check behind `AndroidShell.openLink` (ui/src/state/links.ts): which
 * addresses the page may hand to another app with ACTION_VIEW. The same
 * rule as the desktop shell's src-tauri/src/links.rs: http, https,
 * mailto and a tel: of digits alone only, a host for a web address, no
 * whitespace or control characters, and a bound on the length. The address is a remote
 * sender's, and an intent for `intent:`, `file:`, `content:` or a scheme
 * some installed app claims would reach whatever claims it.
 *
 * Plain JVM, no Android types, so src/test runs it.
 */
object Links {
  const val MAX_URL = 8192

  /**
   * A shared place's "Open in maps" (ui/src/state/content.ts mapsUrl): a
   * geo: URI of coordinates alone, `geo:LAT,LON?q=LAT,LON`, for the maps
   * app; nothing else after the scheme.
   */
  private val GEO = Regex("^geo:-?\\d{1,3}(\\.\\d+)?,-?\\d{1,3}(\\.\\d+)?(\\?q=-?\\d{1,3}(\\.\\d+)?,-?\\d{1,3}(\\.\\d+)?)?$", RegexOption.IGNORE_CASE)

  /** A profile card's phone (ui/src/state/vcard-profiles.ts telHref): digits, a + in front at most. */
  private val TEL = Regex("^tel:\\+?[0-9]{1,32}$", RegexOption.IGNORE_CASE)

  /** t.me's names, as ui/src/state/telegram-link.ts has them. */
  private val TELEGRAM = Regex("^https://(t\\.me|telegram\\.me|telegram\\.dog)/.", RegexOption.IGNORE_CASE)

  /**
   * A link another app opens this one with, for the page to read
   * (ui/src/state/os-links.ts): xmpp:, and where the user chose this app for
   * Telegram's links (the manifest's TelegramLinks), tg: and t.me's pages.
   */
  fun forPage(uri: String): Boolean =
    uri.length <= MAX_URL && (uri.startsWith("xmpp:", ignoreCase = true) || uri.startsWith("tg:", ignoreCase = true) || TELEGRAM.containsMatchIn(uri))

  fun openable(url: String): Boolean {
    if (url.isEmpty() || url.length > MAX_URL) return false
    if (url.any { it.isWhitespace() || it.isISOControl() }) return false
    val lower = url.take(8).lowercase()
    if (lower.startsWith("geo:")) return GEO.matches(url)
    if (lower.startsWith("tel:")) return TEL.matches(url)
    if (lower.startsWith("mailto:")) return url.length > "mailto:".length
    if (!(lower.startsWith("https://") || lower.startsWith("http://"))) return false
    val rest = url.substring(url.indexOf("://") + 3)
    val host = rest.split('/', '?', '#').first()
    return host.isNotEmpty()
  }
}
