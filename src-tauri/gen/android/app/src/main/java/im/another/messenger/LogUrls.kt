package im.another.messenger

/**
 * A refused address as the log says it (src-tauri/src/navigation.rs
 * `log_origin`, the same rule): scheme and host (with the port), never the
 * path, the query or the fragment, nor a user and password before the
 * host. A gateway's web app carries its secrets in the address
 * (`#tgWebAppData=…`, a redirect's `code=` or `token=`), and logcat is not
 * the place for them. An address with no host says its scheme alone
 * (`data:`, `blob:`); anything else, `an address`. Characters a host does
 * not have come out as `?`, so no line is forged into the log. Pure.
 */
object LogUrls {
  fun origin(url: Any?): String {
    val s = url?.toString()?.trim() ?: return "an address"
    val colon = s.indexOf(':')
    if (colon <= 0) return "an address"
    val scheme = s.substring(0, colon)
    val ok = scheme[0].isAsciiLetter() && scheme.all { it.isAsciiLetter() || it in '0'..'9' || it == '+' || it == '-' || it == '.' }
    if (!ok) return "an address"
    val lower = scheme.lowercase()
    val rest = s.substring(colon + 1)
    val after = when {
      rest.startsWith("//") -> rest.substring(2)
      rest.startsWith("\\\\") -> rest.substring(2)
      else -> return "$lower:"
    }
    val end = after.indexOfFirst { it == '/' || it == '\\' || it == '?' || it == '#' }.let { if (it < 0) after.length else it }
    val authority = after.substring(0, end)
    val host = authority.substringAfterLast('@')
    val clean = host.map { c -> if (c.isAsciiLetter() || c in '0'..'9' || c in ".-_:[]%") c else '?' }.joinToString("")
    return "$lower://$clean"
  }

  private fun Char.isAsciiLetter(): Boolean = this in 'a'..'z' || this in 'A'..'Z'
}
