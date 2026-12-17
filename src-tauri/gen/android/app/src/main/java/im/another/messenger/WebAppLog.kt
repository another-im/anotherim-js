package im.another.messenger

/**
 * A hosted app's console and network as lines for the app's log
 * (src-tauri/src/webapp_log.rs has the same rules; ui/src/state/webapp-log.ts
 * too): `[webapp <name>] <level> <event> <url> <status>: <message>`, the
 * parts there are. An address loses its query and fragment (tokens and
 * Telegram's initData travel there), a known secret's `name=value` is
 * masked, a message is one line and bounded; no body, no cookie, no header
 * but the two that forbid framing. [Budget]: [MAX_LINES] a session, then
 * one "suppressed N" line when it ends. AppHostActivity watches only when
 * the page opened the app with logging on. Pure.
 */
object WebAppLog {
  const val MAX_LINES = 200
  const val MAX_MESSAGE = 500
  const val MAX_URL = 300
  const val MASK = "…"

  val SECRET_KEYS = listOf(
    "tgwebappdata", "initdata", "query_id", "user", "auth_date", "hash", "signature", "token", "access_token",
    "id_token", "refresh_token", "session", "sid", "code", "password", "secret", "key", "api_key", "apikey",
  )

  /** An address with its query and fragment cut, `data:` to its type alone, one line, bounded. */
  fun bareUrl(url: String?): String {
    val u = (url ?: "").trim()
    if (u.length >= 5 && u.substring(0, 5).lowercase() == "data:") {
      val end = u.indexOfFirst { it == ',' || it == ';' }.let { if (it < 0) u.length else it }
      return clip(clean(u.substring(0, end) + if (end < u.length) ",$MASK" else ""), MAX_URL)
    }
    val cut = u.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) u else u.substring(0, it) }
    return clip(clean(cut), MAX_URL)
  }

  private val URL_IN_TEXT = Regex("""(?i)\b(?:[a-z][a-z0-9+.\-]*://|data:)[^\s"'<>`)\]}]*""")

  /** Free text made safe: every address in it bare, every secret's `name=value` masked, one line, bounded. */
  fun redact(text: String?): String {
    val flat = clean(text ?: "")
    val bare = URL_IN_TEXT.replace(flat) { bareUrl(it.value) }
    return clip(maskSecrets(bare), MAX_MESSAGE)
  }

  private val SECRET = Regex("""(?i)(?<![A-Za-z0-9_])(""" + SECRET_KEYS.joinToString("|") { Regex.escape(it) } + """)=([^\s&"',;]*)""")

  /** Every `name=value` of a [SECRET_KEYS] name masked. */
  fun maskSecrets(text: String): String =
    SECRET.replace(text) { m -> m.groupValues[1] + "=" + if (m.groupValues[2].isEmpty()) "" else MASK }

  private fun clean(text: String): String {
    val sb = StringBuilder(text.length)
    var space = false
    for (ch in text) {
      val c = if (ch.isISOControl()) ' ' else ch
      if (c == ' ') {
        if (!space && sb.isNotEmpty()) sb.append(' ')
        space = true
      } else {
        sb.append(c)
        space = false
      }
    }
    return sb.toString().trimEnd()
  }

  private fun clip(text: String, max: Int): String {
    val n = text.codePointCount(0, text.length)
    if (n <= max) return text
    return text.substring(0, text.offsetByCodePoints(0, max - 1)) + MASK
  }

  /** The app's name in the prefix: one line, no brackets, bounded. */
  fun appName(name: String?): String {
    val n = clip(clean((name ?: "").replace("]", "").replace("[", "")), 60)
    return n.ifEmpty { "app" }
  }

  /** One line, a part left out when empty (status 0 is none). */
  fun line(name: String?, level: String, event: String, url: String?, status: Int, message: String?): String {
    val sb = StringBuilder("[webapp ").append(appName(name)).append("] ").append(level).append(' ').append(event)
    val u = bareUrl(url)
    if (u.isNotEmpty()) sb.append(' ').append(u)
    if (status != 0) sb.append(' ').append(status)
    val m = redact(message)
    if (m.isNotEmpty()) sb.append(": ").append(m)
    return sb.toString()
  }

  /** A session's allowance: [MAX_LINES] lines, the rest counted. */
  class Budget {
    private var written = 0
    var suppressed = 0
      private set

    @Synchronized fun take(): Boolean {
      if (written < MAX_LINES) {
        written++
        return true
      }
      suppressed++
      return false
    }

    /** The session's last line, when it lost any. */
    @Synchronized fun endLine(name: String?): String? =
      if (suppressed > 0) "[webapp ${appName(name)}] warning log suppressed $suppressed more lines" else null
  }

  /** A WebView console message's level by its kind's name (ConsoleMessage.MessageLevel). */
  fun consoleLevel(kind: String?): String = when (kind?.uppercase()) {
    "ERROR" -> "error"
    "WARNING" -> "warning"
    "DEBUG", "TIP" -> "debug"
    "LOG" -> "log"
    else -> "info"
  }

  /** The headers that keep a response out of a frame, as one message; "" when it sets neither. */
  fun frameBlockers(xFrameOptions: String?, csp: String?): String {
    val parts = ArrayList<String>()
    xFrameOptions?.trim()?.takeIf { it.isNotEmpty() }?.let { parts.add("X-Frame-Options: " + clip(clean(it), 100)) }
    csp?.split(';', ',')?.map { it.trim() }?.firstOrNull { it.lowercase().startsWith("frame-ancestors") }?.let { parts.add("CSP " + clip(clean(it), 200)) }
    return parts.joinToString("; ")
  }

  /** A header's value by name, whatever its case. */
  fun header(headers: Map<String, String>?, name: String): String? =
    headers?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

  /** One event as the activity's hooks say it: its level and its line. */
  data class Event(val level: String, val line: String)

  /** WebChromeClient.onConsoleMessage: the level by its kind, where it was said. */
  fun console(name: String?, kind: String?, source: String?, lineNumber: Int, message: String?): Event {
    val level = consoleLevel(kind)
    val at = bareUrl(source).let { if (it.isNotEmpty() && lineNumber > 0) "$it:$lineNumber" else it }
    return Event(level, line(name, level, "console", at, 0, message))
  }

  /** WebViewClient.onReceivedError: a load that failed (no answer at all). */
  fun loadError(name: String?, url: String?, mainFrame: Boolean, code: Int, description: String?): Event =
    Event("error", line(name, "error", if (mainFrame) "nav" else "net", url, 0, "failed: $code ${description ?: ""}".trim()))

  /** WebViewClient.onReceivedHttpError: an HTTP error, a document's framing headers with it. */
  fun httpError(name: String?, url: String?, mainFrame: Boolean, status: Int, reason: String?, mime: String?, headers: Map<String, String>?): Event {
    val document = mainFrame || (mime ?: "").substringBefore(';').trim().lowercase().let { it == "text/html" || it == "application/xhtml+xml" }
    val blockers = if (document) frameBlockers(header(headers, "X-Frame-Options"), header(headers, "Content-Security-Policy")) else ""
    val words = listOf(reason?.trim().orEmpty(), blockers).filter { it.isNotEmpty() }.joinToString("; ")
    return Event("error", line(name, "error", if (document) "document" else "http", url, status, words))
  }

  /** WebViewClient.onReceivedSslError: the certificate refused (SslError's primary error by name). */
  fun sslError(name: String?, url: String?, primary: Int): Event {
    val why = when (primary) {
      0 -> "not yet valid"
      1 -> "expired"
      2 -> "host name mismatch"
      3 -> "untrusted"
      4 -> "date invalid"
      5 -> "invalid"
      else -> "error $primary"
    }
    return Event("error", line(name, "error", "tls", url, 0, "certificate $why"))
  }

  /** The top frame (the chrome) started or finished loading. */
  fun navigation(name: String?, url: String?, finished: Boolean): Event =
    Event("info", line(name, "info", "nav", url, 0, if (finished) "finished" else "started"))
}
