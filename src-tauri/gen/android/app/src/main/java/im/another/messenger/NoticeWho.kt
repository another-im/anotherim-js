package im.another.messenger

/**
 * How a notice names somebody the person has no name for: the address, with
 * the name they give themselves before it, fitted into the one line a shade
 * shows. push_notice.rs `notice_who` and ui/src/push/who.ts are the same, and
 * tested by the same cases.
 */
object NoticeWho {
  private const val TITLE_MAX = 40
  /** The most of an address beside a name, and the fewest of the name. */
  private const val BESIDE_MAX = 26
  private const val NAME_MIN = 10

  private val INVISIBLE = Regex("\\p{Cf}+")
  private val BLANK = Regex("[\\s\\p{Cc}\\p{Z}]+")

  /** "Name (address)": the name gives way first, and the address keeps its domain's end. The address alone where the name is none or the address again. */
  fun title(name: String, address: String): String {
    val said = name.replace(INVISIBLE, "").replace(BLANK, " ").trim()
    if (address.isEmpty()) return said
    if (said.isEmpty() || said.equals(address, ignoreCase = true)) return fitted(address, TITLE_MAX)
    val beside = fitted(address, BESIDE_MAX)
    val max = maxOf(NAME_MIN, TITLE_MAX - 3 - length(beside))
    return (if (length(said) <= max) said else first(said, max - 1).trimEnd() + "…") + " ($beside)"
  }

  /** Whether `title` is what [title] makes of `address`, whatever name stands before it: it names somebody by the address. */
  fun addressed(title: String, address: String): Boolean =
    address.isNotEmpty() && (title == fitted(address, TITLE_MAX) || title.endsWith(" (${fitted(address, BESIDE_MAX)})"))

  /** The bare address of `jid` as the app shows it, its escapes undone. */
  fun address(jid: String): String {
    val bare = jid.substringBefore('?').substringBefore('/')
    val at = bare.lastIndexOf('@')
    return if (at <= 0) bare else ChatNotices.unescape(bare.substring(0, at)) + bare.substring(at)
  }

  private fun fitted(address: String, max: Int): String {
    val n = length(address)
    if (n <= max) return address
    val at = address.lastIndexOf('@')
    if (at <= 0) return "…" + last(address, max - 1)
    val domain = address.substring(at + 1)
    val room = max - length(domain) - 2
    if (room >= 3) return first(address, room) + "…@" + domain
    return first(address.substring(0, at), 3) + "…@…" + last(domain, max - 6)
  }

  private fun length(s: String) = s.codePointCount(0, s.length)
  private fun first(s: String, n: Int) = if (length(s) <= n) s else s.substring(0, s.offsetByCodePoints(0, n))
  private fun last(s: String, n: Int) = if (length(s) <= n) s else s.substring(s.offsetByCodePoints(s.length, -n))
}
