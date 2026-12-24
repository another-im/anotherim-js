package im.another.messenger

/**
 * A backup code (XEP-0373 5.4: six groups of four, `ABCD-…`) in a text that
 * goes to logcat, to the app's log or out of the app: masked. What is a code
 * and what is not is said in ui/src/log-mask.ts; these are its rules, as
 * src-tauri/src/log_mask.rs writes them, over bytes, and all three are tested
 * on ui/test/log-mask-cases.json. Plain JVM.
 */
object LogMask {
  /** What stands in a code's place. */
  const val MARK = "[code]"

  private const val GROUPS = 6
  /** How far a line is looked at about a run, each way. */
  private const val LINE = 4096

  /** `text` with every backup code in it replaced by [MARK]. */
  fun mask(text: String): String {
    val b = text.toByteArray(Charsets.UTF_8)
    val found = codes(b)
    return if (found.isEmpty()) text else String(replaced(b, found), Charsets.UTF_8)
  }

  /** The same over bytes, whatever else they are. */
  fun mask(b: ByteArray): ByteArray = codes(b).let { if (it.isEmpty()) b else replaced(b, it) }

  private fun replaced(b: ByteArray, found: List<IntRange>): ByteArray {
    val out = java.io.ByteArrayOutputStream(b.size)
    var done = 0
    for (r in found) {
      out.write(b, done, r.first - done)
      out.write(MARK.toByteArray())
      done = r.last + 1
    }
    out.write(b, done, b.size - done)
    return out.toByteArray()
  }

  private fun codes(b: ByteArray): List<IntRange> {
    val scan = Scan(b)
    val found = ArrayList<IntRange>()
    var i = 0
    while (i < b.size) {
      if (!run(b, i)) {
        i++
        continue
      }
      val e = runEnd(b, i)
      val at = if (e - i >= 4) scan.codeAt(i, e) else null
      if (at?.code == true) found.add(at.from until at.to)
      i = at?.to ?: e
    }
    return found
  }

  /** What a run begins or is: a code to mask, or a fingerprint to step over. */
  private class Found(val from: Int, val to: Int, val code: Boolean)

  private fun at(b: ByteArray, i: Int): Int = if (i in b.indices) b[i].toInt() and 0xff else -1
  private fun digit(c: Int) = c in 0x30..0x39
  private fun upper(c: Int) = c in 0x41..0x5a
  private fun lower(c: Int) = c in 0x61..0x7a
  private fun letter(c: Int) = upper(c) || lower(c)
  private fun run(b: ByteArray, i: Int) = at(b, i).let { digit(it) || letter(it) }
  private fun among(c: Int, chars: String) = c >= 0 && chars.indexOf(c.toChar()) >= 0

  private fun runEnd(b: ByteArray, from: Int): Int {
    var i = from
    while (run(b, i)) i++
    return i
  }

  private fun hex(b: ByteArray, i: Int, n: Int): Boolean =
    (i until i + n).all { k -> at(b, k).let { digit(it) || it in 0x41..0x46 || it in 0x61..0x66 } }

  /** The end of the up to eight backslashes at `i`. */
  private fun slashes(b: ByteArray, i: Int): Int {
    var j = i
    while (j < i + 8 && at(b, j) == 0x5c) j++
    return j
  }

  /** `b` at `i` begins, whatever its case, with `w` (in small letters). */
  private fun has(b: ByteArray, i: Int, w: String): Boolean {
    if (i < 0 || i + w.length > b.size) return false
    for (k in w.indices) {
      val c = at(b, i + k)
      if ((if (upper(c)) c + 0x20 else c) != w[k].code) return false
    }
    return true
  }

  /** Where the one of `words` that `b` at `i` begins with ends, or -1. */
  private fun word(b: ByteArray, i: Int, words: Array<String>): Int {
    for (w in words) if (has(b, i, w)) return i + w.length
    return -1
  }

  /** A `%XX` of `codes` at `i`, encoded up to four times over (`%2520`). */
  private fun percent(b: ByteArray, i: Int, codes: Array<String>): Int {
    var j = i + 1
    repeat(4) {
      val end = word(b, j, codes)
      if (end >= 0) return end
      if (!has(b, j, "25")) return -1
      j += 2
    }
    return -1
  }

  private val SPACES_PERCENT = arrayOf("20", "09", "0a", "0d")
  private val SPACES_JSON = arrayOf("u0020", "u0009", "u000a", "u000d", "u00a0")
  private val DASHES_JSON = arrayOf("u002d", "u2010", "u2011", "u2012", "u2013", "u2014", "u2015", "x2d")
  private val DASH_PERCENT = arrayOf("2d")
  private val DASHES_PERCENT = arrayOf("%e2%80%90", "%e2%80%91", "%e2%80%92", "%e2%80%93", "%e2%80%94", "%e2%80%95")

  /** The end of one space or line break at `i`, plain or escaped, or -1. */
  private fun space(b: ByteArray, i: Int): Int = when (at(b, i)) {
    0x20, 0x09, 0x0d, 0x0a, 0x2b -> i + 1
    0xc2 -> if (at(b, i + 1) == 0xa0) i + 2 else -1
    0x25 -> percent(b, i, SPACES_PERCENT)
    0x5c -> slashes(b, i).let { j -> if (among(at(b, j), "nrt \n")) j + 1 else word(b, j, SPACES_JSON) }
    else -> -1
  }

  private fun spaces(b: ByteArray, from: Int): Int {
    var i = from
    repeat(12) {
      val j = space(b, i)
      if (j < 0) return i
      i = j
    }
    return i
  }

  /** The end of a dash at `i`: a keyboard's, a typographer's (U+2010 to U+2015, U+2212), or one escaped; or -1. */
  private fun dash(b: ByteArray, i: Int): Int {
    val j = slashes(b, i)
    if (j > i) word(b, j, DASHES_JSON).let { if (it >= 0) return it }
    return when (at(b, j)) {
      0x2d -> j + 1
      0xe2 -> if ((at(b, j + 1) == 0x80 && at(b, j + 2) in 0x90..0x95) || (at(b, j + 1) == 0x88 && at(b, j + 2) == 0x92)) j + 3 else -1
      0x25 -> if (j != i) -1 else percent(b, i, DASH_PERCENT).let { if (it >= 0) it else word(b, i, DASHES_PERCENT) }
      else -> -1
    }
  }

  /** A dash with whatever spaces stand about it. */
  private fun dashed(b: ByteArray, i: Int): Int = dash(b, spaces(b, i)).let { if (it < 0) -1 else spaces(b, it) }

  private fun ellipsis(b: ByteArray, i: Int): Boolean =
    has(b, i, "...") || (at(b, i) == 0xe2 && at(b, i + 1) == 0x80 && at(b, i + 2) == 0xa6) || slashes(b, i).let { it > i && has(b, it, "u2026") }

  /** Where the run that begins at `s` begins once an escape's own letters are off it (`\nABCD`, `%20ABCD`, `\u0022ABCD`). */
  private fun pastEscape(b: ByteArray, s: Int): Int = when (at(b, s - 1)) {
    0x25 -> {
      var j = s
      var n = 0
      while (n < 3 && has(b, j, "25") && hex(b, j + 2, 2)) {
        j += 2
        n++
      }
      if (hex(b, j, 2)) j + 2 else s
    }
    0x5c -> when {
      at(b, s) == 'u'.code && hex(b, s + 1, 4) -> s + 5
      at(b, s) == 'x'.code && hex(b, s + 1, 2) -> s + 3
      among(at(b, s), "nrt") -> s + 1
      else -> s
    }
    else -> s
  }

  /** The groups of four of a chain, and what letters they hold. */
  private class Chain {
    var n = 0
    var end = 0
    var lower = false
    var upper = false
    var digit = false

    /** A chain begun before this is the end of this one: where this is no code, neither is that. */
    var next = 0
    private var row = 0
    private var most = 0
    private var other = 0

    val letters get() = lower || upper
    val oneCase get() = !(lower && upper)

    /** Eight groups and more in a row of hex digits, and little else about them. */
    val fingerprint get() = most >= 8 && other <= 3

    /** The group at `s` taken; not one of the other case, where `only` is asked. */
    fun push(b: ByteArray, s: Int, only: Boolean): Boolean {
      var lo = lower
      var up = upper
      var di = digit
      for (k in s until s + 4) {
        val c = at(b, k)
        lo = lo || lower(c)
        up = up || upper(c)
        di = di || digit(c)
      }
      if (only && lo && up) return false
      // From a later group the chain is this one's end; past the last letter it may go on in the other case.
      if ((s until s + 4).any { letter(at(b, it)) }) next = s + 1 else if (!lo && !up) next = s
      lower = lo
      upper = up
      digit = di
      row = if (hex(b, s, 4)) row + 1 else 0
      if (row == 0) other++
      most = maxOf(most, row)
      n++
      end = s + 4
      return true
    }
  }

  /** The groups from `s` on, joined by a dash, or by a dash or a space (then of one case). */
  private fun chain(b: ByteArray, s: Int, spaced: Boolean): Chain {
    val c = Chain()
    if (!c.push(b, s, spaced)) {
      c.end = s + 4
      c.next = s + 1
      return c
    }
    while (true) {
      var i = dashed(b, c.end)
      if (i < 0 && spaced) i = spaces(b, c.end).let { if (it > c.end) it else -1 }
      if (i < 0) break
      val e = runEnd(b, i)
      if (e < i + 4 || (spaced && e > i + 4) || !c.push(b, i, spaced) || e > i + 4) break
    }
    return c
  }

  private val SIGNS = arrayOf(
    "openpgp", "backup", "back_up", "backedup", "backed_up", "restore", "sync", "passphrase", "secret_encrypt", "secret_decrypt", "takesecret", "keyfrom",
  )
  private val SIGN_WORDS = arrayOf("ox", "code")

  /** A word of the line by which a bare run in it may be a code, at `i`. */
  private fun sign(b: ByteArray, i: Int): Boolean {
    if (!among(at(b, i) or 0x20, "obrsptkc")) return false
    return word(b, i, SIGNS) >= 0 || (!letter(at(b, i - 1)) && word(b, i, SIGN_WORDS).let { it >= 0 && !letter(at(b, it)) })
  }

  private fun lineEnd(b: ByteArray, from: Int): Int {
    var i = from
    while (i < b.size && b[i] != '\n'.code.toByte()) i++
    return i
  }

  /** Whether what stands before `s` names a code: `code` or `passphrase`, and what comes between a name and its value. */
  private fun named(b: ByteArray, s: Int): Boolean {
    val from = maxOf(0, s - 48)
    var i = s
    repeat(16) {
      if (i < s && ((i - 4 >= from && has(b, i - 4, "code")) || (i - 10 >= from && has(b, i - 10, "passphrase")))) return true
      i = when {
        i - 3 >= from && at(b, i - 3) == 0x25 && hex(b, i - 2, 2) -> i - 3
        i - 6 >= from && at(b, i - 6) == 0x5c && at(b, i - 5) == 'u'.code && hex(b, i - 4, 4) -> i - 6
        i - 2 >= from && at(b, i - 2) == 0x5c && among(at(b, i - 1), "nrt") -> i - 2
        i - 1 >= from && among(at(b, i - 1), "\"'{}[(:=> \t\r\n\\") -> i - 1
        else -> return false
      }
    }
    return false
  }

  /**
   * One reading of a text, from its start to its end. A chain that is no
   * code is not walked again from its next group, nor a line looked through
   * again for its next run: the time goes by the text's length alone,
   * whatever is in it.
   */
  private class Scan(private val b: ByteArray) {
    /** What begins before these begins no chain that is a code: one walked already had it. */
    private var noDashed = 0
    private var noSpaced = 0

    /** Where the line last looked at begins and ends, and the first word of a backup from there on. */
    private var from = 0
    private var to = -1
    private var sign = -1

    /** Whether the line or lines `s` to `e` stands in speak of a backup. */
    private fun signed(s: Int, e: Int): Boolean {
      if (to < 0) to = lineEnd(b, 0)
      while (to < s) {
        from = to + 1
        to = lineEnd(b, from)
      }
      val near = maxOf(from, s - LINE)
      if (sign < near) {
        sign = near
        while (sign < b.size && !sign(b, sign)) sign++
      }
      return sign < minOf(if (e > to) lineEnd(b, e) else to, e + LINE)
    }

    fun codeAt(s: Int, e: Int): Found? {
      val own = pastEscape(b, s)
      if (e - 4 >= noDashed) {
        // Joined by dashes: whatever stands glued to the first group.
        val c = chain(b, e - 4, false)
        if (c.n >= GROUPS) {
          if (c.letters) return Found(e - 4, c.end, !c.fingerprint)
          noDashed = c.next
        } else if (e - own == 4 && c.n > 1 && c.letters && c.oneCase && at(b, own - 1) != 0x2d) {
          // Cut short: whole groups, a part of the next, an ellipsis.
          val part = dashed(b, c.end).let { if (it < 0) c.end else runEnd(b, it) }
          if (ellipsis(b, part) && (!c.lower || signed(own, part))) return Found(own, part, true)
        }
      }
      if (e - own == 4 && own >= noSpaced) {
        val c = chain(b, own, true)
        if (c.n >= GROUPS && c.letters) {
          if (c.fingerprint) return Found(own, c.end, false)
          if (!c.lower || (c.digit && signed(own, c.end))) return Found(own, c.end, true)
        }
        noSpaced = c.next
      }
      if (e - own == 24) {
        val r = (own until e).map { at(b, it) }
        val lo = r.any(::lower)
        val up = r.any(::upper)
        if (!(lo || up) || among(at(b, e), "_+/=-")) return null
        val glued = own == s && among(at(b, s - 1), "_+/-")
        if ((!glued && lo != up && r.none { among(it, "0oO") } && !hex(b, own, 24) && signed(own, e)) || named(b, own)) return Found(own, e, true)
      }
      return null
    }
  }
}
