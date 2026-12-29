package im.another.messenger

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One session of the headless backend (HeadlessBackend), on its caller's
 * thread: the store asked and opened as far as this device may open it, the
 * accounts and their chat lists read, the `notify <Notify>` events posted as
 * real notices, a chat read elsewhere withdrawn, and at the end the backend
 * stopped and the summaries of what it did not settle shown.
 *
 * Two callers: connect-on-push's
 * run (PushConnectWorker), which ends when [PushConnect.Run.over] says so,
 * and "Stay connected"'s session (ConnectedService) when the process came
 * up with no activity -- after a reboot, an app update or the system's
 * restart of the service -- which ends only when the service stops or the
 * session cannot go on ([PushConnect.Run.held]). [halted] is asked first on
 * every turn (the job stopped by the system, the service stopped), [over]
 * after each poll; either one's reason ends the session. When the activity
 * is created meanwhile, its setup adopts the backend: the session leaves
 * it running and returns false.
 *
 * A notice's Reply or Mark as read pressed while no backend ran
 * (NoticeActions) waits for a session: once the store is open
 * and the accounts are listed it is sent ([errands]); in the call tier or
 * for an account not listed the reply says it was not sent.
 */
class HeadlessSession(
  private val ctx: Context,
  private val calls: CallsShell,
  private val halted: () -> String?,
  private val over: (PushConnect.Run, Long, Boolean) -> String?,
  /** How long one poll waits for a frame: a push run's budget is counted in it; a long-held session waits long and is woken (HeadlessBackend.wake). */
  private val pollMs: Long = POLL_MS,
) {
  private val run = PushConnect.Run(now())
  private val chats = HashMap<String, Map<String, PushConnect.Chat>>()
  private val chatTokens = HashMap<String, String>()
  private val parked = HashMap<String, MutableList<JSONObject>>()
  private val ringing = AtomicBoolean(false)
  /** A call answered or placed here is on this backend: the session is the call's until it ends. */
  private val inCall = AtomicBoolean(false)
  private val callsChanged: () -> Unit = {
    ringing.set(calls.coordinator.hasCalls())
    inCall.set(calls.coordinator.inCall())
  }
  /** What the newest incoming files are ([PushConnect.mediaWord]), by `acc`, bare chat and stamp, for their notices' words. */
  private val seen = object : LinkedHashMap<String, String>() {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?) = size > SEEN_MAX
  }
  /** The chats whose idless summary has quieted one notice of this run already (PushConnect.quietOver). */
  private val covered = HashSet<String>()

  /** Run until over: true when it ended and stopped the backend, false when the app adopted it. */
  fun go(): Boolean {
    // The summaries went up when their pushes came, maybe in a process
    // gone since: their messages are told of by a push, so the readable
    // notice for one replaces the summary without a second sound.
    // One shown without a sound for its chat's rule is known on disk alone (NoticeTold), or a mention would not ring.
    for (p in PushConnect.pending(ctx)) if (p.shown && !p.sealed && !p.quiet) PushNotices.noteTold(p.key, p.ids, byPush = true)
    calls.onMain {
      calls.coordinator.addListener(callsChanged)
      callsChanged()
    }
    try {
      return loop()
    } finally {
      calls.onMain { calls.coordinator.removeListener(callsChanged) }
    }
  }

  private fun loop(): Boolean {
    // Nobody is looking (XEP-0352), before anything else: libtacky takes
    // the person for present until told, and an account signed in as active
    // would have the server send every presence, and end its long wait
    // between two wakes. The activity says 1 (NetworkWatch.foreground),
    // nothing here does. Never answered, so no token.
    send(PushConnect.request("conn", "set_active", JSONObject().put("active", 0)))
    // `storage info`: a split store runs in the call tier
    // (PushConnect.callOnly), then `storage status`.
    send(PushConnect.request("storage", "info", JSONObject(), INFO))
    var why: String? = null
    while (why == null) {
      // A call that is up outlasts the job's time and its service: the end
      // of the run would hang it up. Answered from a headset, the app may
      // never come up to take the backend over.
      why = if (inCall.get()) null else halted()
      if (why != null) break
      if (HeadlessBackend.adopted()) break
      // In the call tier the summaries are the notices: a push that came
      // during the run shows now, not after it.
      if (run.callOnly) showSummaries()
      val text = HeadlessBackend.poll(pollMs)
      if (text != null) PushConnect.parse(text)?.let { take(it) }
      why = if (inCall.get()) run.broken else over(run, now(), ringing.get())
      if (run.looks) for (acc in chats.keys) if (run.settled(acc, now())) search(acc)
    }
    val decidedAt = now()
    if (why == null || HeadlessBackend.adopted()) {
      // The activity took the backend over: its page has the session now.
      // Between two frames too: the next one is then refused, which is no broken run.
      PushLog.say(tag = PushConnect.TAG, text = "connect-on-push: handed over to the app")
      settleErrands()
      PushConnect.take(ctx, decidedAt)
      return false
    }
    PushLog.say(tag = PushConnect.TAG, text = "connect-on-push: run over: $why")
    settleErrands()
    // What waited for a chat list that never came goes out with the names known.
    for (acc in parked.keys.toList()) flush(acc)
    HeadlessBackend.stop()
    ReadStart.gone()
    // Its calls go with it: a ringing one would ring on with nothing to end it.
    calls.onMain { calls.coordinator.backendGone() }
    if (run.callOnly) UnrungCalls.keep(ctx, run.start)
    val senderless = if (run.callOnly) sealedRun(decidedAt) else emptyList()
    val taken = PushConnect.takeWhere(ctx) { it.at < decidedAt && it !in senderless }
    for (p in run.stale(taken, decidedAt)) ShellNotifications.withdrawSealed(ctx, p.key)
    // Shown for a run that was late, and read by it since.
    for (p in taken) if (p.sealed && p.shown && !run.mentionLeft(p, decidedAt)) MentionNotices.withdraw(ctx, p.key)
    PushConnectWorker.fallback(ctx, run.fallback(taken, decidedAt), mayBeCall = true)
    if (walking) PushConnect.walksDone(ctx, cut)
    return true
  }

  /** The accounts whose earlier locked run was killed at its work, and whether this one has begun (PushConnect.walksBegin). */
  private var cut: Set<String> = emptySet()
  private var walking = false

  /**
   * The pushes that named no chat, as a locked run leaves them (PushSilence):
   * those that brought nothing go, with the quiet notice a late run or an
   * earlier one put up; one the next run is to read for stays kept, and is
   * answered; for the rest the quiet notice, beside a chat's own.
   */
  private fun sealedRun(now: Long): List<PushConnect.Pending> {
    val again = ArrayList<PushConnect.Pending>()
    for (p in PushConnect.pending(ctx).filter { it.senderless && it.at < now }) {
      val seen = run.seen(p.acc, PushNotices.noticeJid(p.acc) in cut, !RoomsHeld.doubt(ctx, p.acc, now), UnrungCalls.answered(ctx, p.acc, run.start, p.first, run.walkFrom(p.acc), p.at))
      val v = PushSilence.of(seen, p.at, run.walkFrom(p.acc))
      PushLog.say(tag = PushConnect.TAG, text = "connect-on-push: a push that named no chat: ${v.name.lowercase()} (${PushLog.chat(p.acc, "")}) $seen")
      if (v == PushSilence.Verdict.AGAIN) {
        again.add(p)
        continue
      }
      PushConnect.takeWhere(ctx) { it == p }
      if (v == PushSilence.Verdict.NOTHING) {
        ShellNotifications.withdraw(ctx, p.key)
        continue
      }
      // One a late run showed was taken down by the chat's notice this run put up: again, beside it.
      PushConnectWorker.fallback(ctx, listOf(if (SealedNotices.posted(p.acc) >= run.start) p.copy(shown = false) else p), beside = true, mayBeCall = seen.callsAnswered != true)
    }
    // A quiet notice of an earlier run whose pushes were for calls this one named: theirs stand instead, if the rest is known too.
    for (acc in UnrungCalls.kept(ctx)) {
      val last = UnrungCalls.allNamed(ctx, acc) ?: continue
      val seen = run.seen(acc, acc in cut, !RoomsHeld.doubt(ctx, acc, now), !UnrungCalls.since(acc, run.start))
      if (PushSilence.of(seen, last, run.walkFrom(acc)) != PushSilence.Verdict.NOTHING) continue
      PushLog.say(tag = PushConnect.TAG, text = "connect-on-push: the quiet notice was for a call told by name now, withdrawn (${PushLog.chat(acc, "")})")
      UnrungCalls.forgetAccount(ctx, acc)
      ShellNotifications.withdraw(ctx, acc + "\u001f")
    }
    if (again.isNotEmpty()) {
      PushConnectWorker.enqueue(ctx)
      // The next run may be put off for long: the notice then, as for any push.
      PushConnectWorker.watch(ctx)
    }
    return again
  }

  private fun send(frame: String) {
    if (!HeadlessBackend.send(frame)) run.broke("the backend is gone")
  }

  private fun take(frame: PushConnect.Frame) {
    val t = now()
    when (frame) {
      is PushConnect.Frame.Result -> answered(frame.token, frame.data)
      is PushConnect.Frame.Error -> refused(frame.token, frame.message)
      is PushConnect.Frame.Event -> event(frame.module, frame.name, frame.args, t)
    }
  }

  private fun answered(token: String, data: Any?) {
    when (token) {
      INFO -> {
        if (PushConnect.callOnly(data)) sealing()
        status()
      }
      STATUS -> {
        val status = data as? String ?: ""
        if (!PushConnect.gated(status)) return accounts()
        // Already in the call tier: nothing this job may open further,
        // and nothing more is needed to seal.
        if (status == "call") {
          sealing()
          return accounts()
        }
        // A locked store opens with this device's key, where it keeps one;
        // a migration waits for the app's own start.
        val unlock = if (status == "locked") PushConnect.unlock(ctx) else null
        if (unlock == null) run.broke("the store is locked ($status)")
        else send(PushConnect.request("storage", "unlock", unlock, UNLOCK))
      }
      // The split vault: the same
      // `unlock {key}` answers "" whether it opened everything (an
      // unsplit store) or only the call tier (a split one), so the status
      // is asked again to tell `unlocked` from `call`.
      UNLOCK -> send(PushConnect.request("storage", "status", JSONObject(), RESTATUS))
      RESTATUS -> {
        val status = data as? String ?: ""
        val why = PushConnect.afterUnlock(status)
        if (why != null) return run.broke(why)
        if (status == "call") sealing()
        accounts()
      }
      ACCOUNTS -> {
        val list = (data as? JSONArray)?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
        run.expect(list)
        if (run.callOnly) {
          cut = PushConnect.walksBegin(ctx, list)
          walking = true
        } else {
          for ((chat, ids) in NoticeTold.owed(ctx)) {
            if (chat.first !in list) continue
            val token = "$TOLD${toldTokens.size}"
            toldTokens[token] = chat to ids
            send(PushConnect.request("notify", "told", NoticeTold.args(chat.first, chat.second, ids), token))
          }
        }
        declareTargets()
        errands(list)
        list.forEachIndexed { i, acc ->
          val token = "$CHATS$i"
          chatTokens[token] = acc
          send(PushConnect.request("chatlist", "get", JSONObject().put("acc", acc), token))
        }
        // A notice parked for an account not among them has no list coming.
        for (acc in parked.keys.toList()) if (acc !in list) flush(acc)
      }
      else -> {
        errandTokens.remove(token)?.let { e ->
          // A mark's first frame answered waits for its second.
          if (token !in lastFrames) return
          return NoticeActions.done(ctx, e, NoticeActions.Outcome.Done)
        }
        lookTokens.remove(token)?.let { (acc, chat, count) ->
          run.awaiting.remove(token)
          looked(acc, chat, count, data as? JSONArray ?: JSONArray())
          return
        }
        if (token.startsWith(PREFS)) {
          run.awaiting.remove(token)
          run.archive(token.removePrefix(PREFS), data as? JSONObject)
          return
        }
        toldTokens[token]?.let { (chat, ids) ->
          NoticeTold.taken(ctx, chat.first, chat.second, ids)
          return
        }
        targetTokens.remove(token)?.let { c ->
          run.awaiting.remove(token)
          if (c.public) PushTargets.stood(ctx, c.acc)
          // The new node stands: the old one withdrawn (never answered).
          send(PushConnect.request("push", "remove_target", c.removeTarget))
          PushTargets.declared(ctx, c)
          // All of them stand: nothing owed any more.
          PushTargets.owed(ctx, PushServiceImpl.status(ctx))
          return
        }
        chatTokens.remove(token)?.let { acc ->
          chats[acc] = PushConnect.chats(data).also { ChatFaces.checked(ctx, acc, it) }
          flush(acc)
        }
      }
    }
  }

  /** The rooms being read for a sealed wake's message, by token: the account, the chat and how many messages the catch-up brought there. */
  private val lookTokens = HashMap<String, Triple<String, String, Int>>()

  private var lookSeq = 0

  /**
   * A room's catch-up brought `count` messages in a run for a sealed wake. libtacky tells of a mention there by its
   * `notify <Notify>`, held up to 10 s for the read points, and says nothing
   * where there is none: the room's newest rows say so at once.
   */
  private fun look(acc: String, chat: String, count: Int) {
    if (count <= 0 || run.callOnly || !chat.endsWith("?join") || !run.looks) return
    ask(acc, chat, count)
  }

  /** The accounts [search] was done for. */
  private val searched = HashSet<String>()

  /**
   * The message a wake named may be here already, brought by a run that was
   * ended before it told of it: no catch-up brings it again. Its room is
   * read once `acc` is settled, or, where the wake named none, the
   * account's rooms on mentions only, [SEARCH_ROOMS] at most.
   */
  private fun search(acc: String) {
    if (!run.looks || !run.looking(acc) || !searched.add(PushNotices.noticeJid(acc))) return
    val mine = PushConnect.pending(ctx).filter { it.sealed && PushNotices.noticeJid(it.acc) == PushNotices.noticeJid(acc) }
    val named = mine.map { it.jid }.filter { it.isNotEmpty() }
    val rules = PushMutes.rules(ctx, acc)
    val rooms = if (mine.all { it.jid.isNotEmpty() }) named
    else chats[acc].orEmpty().filter { (jid, c) -> c.groupchat && rules[jid.removeSuffix("?join").lowercase()]?.let { it.mentions && !it.quiet } == true }.keys.take(SEARCH_ROOMS) + named
    for (chat in rooms.distinct()) ask(acc, chat, 0)
  }

  private fun ask(acc: String, chat: String, count: Int) {
    val token = "$LOOK${lookSeq++}"
    lookTokens[token] = Triple(acc, chat, count)
    run.awaiting.add(token)
    send(PushConnect.request("message", "history", JSONObject().put("acc", acc).put("chat", chat).put("limit", LOOK_ROWS), token))
  }

  private fun looked(acc: String, chat: String, count: Int, rows: JSONArray) {
    var silent = count <= LOOK_ROWS
    val others = ArrayList<String>()
    for (i in 0 until rows.length()) if (!judged(acc, rows.optJSONObject(i) ?: continue, others)) silent = false
    namesOthers(acc, chat, others)
    // A room told of by its mentions alone, with none in it: no alert of it is held.
    val rule = PushMutes.rules(ctx, acc)[chat.removeSuffix("?join").lowercase()] ?: return
    if (count > 0 && silent && !rule.quiet && PushMutes.holds(rule.until, now())) run.nothingIn(acc, chat)
  }

  /** The messages `ids` of a room were read and name nobody here: asked of the shade once for them all. */
  private fun namesOthers(acc: String, chat: String, ids: List<String>) {
    if (ids.isNotEmpty() && chat.endsWith("?join")) MentionNotices.namesAnother(ctx, PushNotices.keyOf(acc, chat), ids)
  }

  /** One message read: false where it names us, which its `notify <Notify>` or its read is to settle; the ids of one that names another go to `others`. */
  private fun judged(acc: String, m: JSONObject, others: MutableList<String>): Boolean {
    if (flag(m.opt("is_outgoing"))) return true
    val ids = listOf(m.optString("origin_id"), m.optString("server_id")).filter { it.isNotEmpty() }
    if (flag(m.opt("mentions_me"))) {
      run.names(acc, ids)
      return false
    }
    val readable = m.optString("unreadable").isEmpty()
    run.judge(acc, ids, readable)
    if (readable) others.addAll(ids)
    return true
  }

  /** What the pushes told of, sent to the backend, by token. */
  private val toldTokens = HashMap<String, Pair<Pair<String, String>, List<String>>>()

  private val targetTokens = HashMap<String, PushTargets.Change>()

  /** Public registrations waiting for their account's session, by the account as PushNotices.noticeJid writes it. */
  private val publicWaiting = HashMap<String, MutableList<PushTargets.Change>>()

  /** The accounts connected in this session, as PushNotices.noticeJid writes them. */
  private val connected = HashSet<String>()

  private var targetSeq = 0

  /** The presses sent for a notice, by token: the answer settles the notice's "Sending: …" line, a refusal says so on it. */
  private val errandTokens = HashMap<String, NoticeActions.Errand>()

  /** Each errand's last frame's token: its answer is the errand's. */
  private val lastFrames = HashSet<String>()

  /**
   * The session ends (or the app takes the backend over) with presses not
   * answered: their frames were handed to the backend, which keeps a reply
   * and sends it as the account connects, so the notice stops saying
   * "Sending".
   */
  private fun settleErrands() {
    val left = errandTokens.filterKeys { it in lastFrames }.values.toSet()
    errandTokens.clear()
    for (e in left) {
      Log.i(NoticeActions.TAG, "the run's ${e.kind} was handed to the backend, not answered")
      NoticeActions.done(ctx, e, NoticeActions.Outcome.Done)
    }
  }

  /**
   * The notices' presses that waited for this session (NoticeActions): sent
   * now the store is open and the accounts are listed -- a reply is
   * stored and goes out as the account connects -- or, in the call tier
   * or for an account not among them, not sent. The notice already shows
   * the reply, or has gone for Mark as read.
   */
  private fun errands(accounts: List<String>) {
    NoticeActions.take(ctx).forEachIndexed { i, e ->
      if (run.callOnly || e.acc !in accounts) return@forEachIndexed NoticeActions.failed(ctx, e)
      val frames = NoticeActions.requests(e)
      frames.forEachIndexed { j, (module, method, args) ->
        val token = "$ERRAND$i-$j"
        errandTokens[token] = e
        if (j == frames.size - 1) lastFrames.add(token)
        send(PushConnect.request(module, method, args, token))
      }
    }
  }

  /**
   * A new token or endpoint (PushTargets): declared for each
   * registration made with the old one, as the page would, before the
   * accounts connect -- libtacky keeps a target and sends it at every
   * fresh session -- in the call tier too. A public target
   * (`set_public_target`) runs push.another.im's register command, which
   * needs the account's session: it goes once the account is connected,
   * unless its backoff is not over (PushTargets.due), and the run waits for
   * its answer. Still wanted until each one is answered
   * (PushTargets.owed): a session that ends first, the process killed, a
   * backoff, leaves it to the next run (PushTargetsRetryWorker).
   */
  private fun declareTargets() {
    if (!PushTargets.wanted(ctx)) return
    for (c in PushTargets.changes(PushTargets.all(ctx), PushServiceImpl.status(ctx))) {
      if (!c.public) {
        declare(c)
        continue
      }
      if (!PushTargets.due(ctx, c.acc, now())) {
        Log.i(PushConnect.TAG, "push: a public registration for a new node waits for its backoff")
        continue
      }
      val acc = PushNotices.noticeJid(c.acc)
      if (acc in connected) declare(c) else publicWaiting.getOrPut(acc) { ArrayList() }.add(c)
    }
  }

  private fun declare(c: PushTargets.Change) {
    val token = "$TARGET${targetSeq++}"
    targetTokens[token] = c
    if (c.public) run.awaiting.add(token)
    send(PushConnect.request("push", c.method, c.setTarget, token))
  }

  private fun refused(token: String, message: String) {
    when (token) {
      // A backend without `storage info` can still be asked the status;
      // a split store is then caught after the unlock (RESTATUS).
      INFO -> status()
      STATUS, UNLOCK, RESTATUS, ACCOUNTS -> run.broke("$token: $message")
      else -> if (token.startsWith(PREFS)) run.awaiting.remove(token) else if (errandTokens.containsKey(token)) {
        val e = errandTokens.remove(token)!!
        // Settled once: a mark's other frame, if still out, is not its answer now.
        errandTokens.entries.removeAll { it.value === e }
        Log.w(NoticeActions.TAG, "the run's ${e.kind} was refused: $message")
        NoticeActions.done(ctx, e, NoticeActions.Outcome.Refused(message))
      } else if (targetTokens.containsKey(token)) {
        // Refused: wanted still, for the next run or the page; a public one backs off.
        val c = targetTokens.remove(token)!!
        run.awaiting.remove(token)
        if (c.public) PushTargets.refused(ctx, c.acc, now())
        Log.w(PushConnect.TAG, "push ${c.method} for a new node refused: $message")
        PushTargets.want(ctx, true)
      } else if (lookTokens.remove(token) != null) run.awaiting.remove(token)
      else chatTokens.remove(token)?.let { acc ->
        chats[acc] = emptyMap()
        flush(acc)
      }
    }
  }

  private fun status() {
    send(PushConnect.request("storage", "status", JSONObject(), STATUS))
  }

  /** The store opens to the call tier only (PushConnect.callOnly): the summaries shown now. */
  private fun sealing() {
    if (run.callOnly) return
    run.callOnly = true
    PushLog.say(tag = PushConnect.TAG, text = "connect-on-push: the call tier only: sealing, the summaries now")
    showSummaries()
  }

  private fun showSummaries() {
    val now = now()
    // One that names no chat waits for what the walk of the archive says ([sealedRun]).
    if (PushConnect.pending(ctx).none { it.at < now && !it.senderless }) return
    PushConnectWorker.fallback(ctx, PushConnect.takeWhere(ctx) { it.at < now && !it.senderless })
  }

  private fun accounts() {
    // `enabled` the integer 1: the filter is an INTEGER column (api.ts accountList).
    send(PushConnect.request("account", "list", JSONObject().put("enabled", 1), ACCOUNTS))
  }

  private fun event(module: String, name: String, args: JSONObject, t: Long) {
    val acc = args.optString("acc")
    when (module) {
      "conn" -> when (name) {
        "State" -> {
          val state = args.optString("state")
          run.state(acc, state, t)
          // As the page's shell-mutes.ts: a connected account's senderless
          // push notice goes, the session alerts for what deserves it. Not
          // in the call tier, which reads nothing: there the notice is all
          // that says something came, until a sealed one for a chat replaces it.
          if (state == "connected" && acc.isNotEmpty() && !run.callOnly) {
            ShellNotifications.withdraw(ctx, "$acc\u001f")
            // That of a push that did not decrypt, which named no account either (PushServiceImpl.undecryptable).
            ShellNotifications.withdraw(ctx, "\u001f")
          }
          // Its session is up: a public registration that waited for it goes now.
          if (state == "connected" && acc.isNotEmpty()) {
            val k = PushNotices.noticeJid(acc)
            connected.add(k)
            publicWaiting.remove(k)?.forEach(::declare)
            // Whom the archive keeps messages of: what it does not keep, its walk does not find (PushSilence).
            if (run.callOnly) {
              run.awaiting.add(PREFS + acc)
              send(PushConnect.request("mam", "prefs", JSONObject().put("acc", acc), PREFS + acc))
            }
          }
        }
        "AuthError", "Disconnected" -> if (acc.isNotEmpty()) run.fail(acc)
      }
      "message" -> {
        run.activity(t)
        when (name) {
          "CatchupStarted" -> if (args.optString("jid").isEmpty()) run.catchup(acc, false, t) else run.room(acc, args.optString("jid"), false, t)
          // The account's archive (jid ""), or one chat's share of it:
          // that chat's unread count is its own from here (PushConnect.Run.readEvidence).
          "CatchupDone" -> if (args.optString("jid").isEmpty()) run.catchup(acc, true, t, args.optString("reason")) else {
            run.room(acc, args.optString("jid"), true, t, read = args.optString("reason").isEmpty())
            run.fetched(acc, args.optString("jid"), args.optInt("count"))
            look(acc, args.optString("jid"), args.optInt("count"))
          }
          // A file's notice says what it is: tacky's body is only its caption.
          "New" -> {
            val m = args.optJSONObject("message")
            if (m != null) ArrayList<String>().let { others ->
              judged(acc, m, others)
              namesOthers(acc, args.optString("jid"), others)
            }
            NoticeWords.install(ctx)
            val word = PushConnect.mediaWord(m)
            if (m != null && word != null && !flag(m.opt("is_outgoing"))) {
              seen[seenKey(acc, args.optString("jid"), m.optLong("timestamp"))] = word
            }
          }
          // Read here or elsewhere: its notice goes, as the page withdraws
          // it (a room's under its bare JID, PushNotices.keyOf), when the
          // read is at or past the newest message it told of; a read point
          // for an older message leaves it (ShellNotifications.readElsewhere,
          // the push review's H4).
          "OwnRead" -> {
            val jid = args.optString("jid")
            if (acc.isNotEmpty() && jid.isNotEmpty()) {
              val upTo = args.optLong("timestamp") / 1000
              run.read(acc, jid, upTo)
              ShellNotifications.readElsewhere(ctx, acc, jid, upTo)
              // A <Notify> parked for the account's chat list (a catch-up's,
              // told before the read point came) is read now: posted at the
              // flush it would put back the notice just withdrawn.
              parked[acc]?.let { readParked(it, jid, args.optLong("timestamp")) }
            }
          }
        }
      }
      // The chat list's word of a chat's unread count: 0 is a summary's
      // message read (PushConnect.Run.readEvidence).
      "chatlist" -> if (name == "Item") {
        val item = args.optJSONObject("item")
        if (item != null && item.has("unread")) {
          val n = item.optInt("unread").coerceAtLeast(0) + if (flag(item.opt("marked_unread"))) 1 else 0
          run.item(item.optString("acc").ifEmpty { acc }, item.optString("jid"), n)
        }
      }
      "notify" -> {
        run.activity(t)
        if (name != "Notify") return
        run.judge(acc, PushNotices.idsOf(args))
        if (acc in chats) show(args) else parked.getOrPut(acc) { ArrayList() }.add(args)
      }
    }
  }

  private fun flush(acc: String) {
    if (acc !in chats) chats[acc] = emptyMap()
    parked.remove(acc)?.forEach { show(it) }
  }

  private fun show(args: JSONObject) {
    val acc = args.optString("acc")
    val words = seen[seenKey(acc, args.optString("jid"), args.optLong("timestamp"))]
    // A summary that named no message rang for this chat already: the
    // first notice read for it replaces it quietly.
    val n = LiveNotices.post(ctx, args, chats[acc] ?: emptyMap(), now(), words) { told ->
      val chat = PushConnect.chatKey(told.key)
      (chat !in covered && PushConnect.quietOver(PushConnect.pending(ctx), told.key)).also { if (it) covered.add(chat) }
    } ?: return
    run.shown.add(PushConnect.chatKey(n.key))
  }

  companion object {
    private const val POLL_MS = 250L
    private const val INFO = PushConnect.TOKEN_PREFIX + "info"
    private const val STATUS = PushConnect.TOKEN_PREFIX + "status"
    private const val UNLOCK = PushConnect.TOKEN_PREFIX + "unlock"
    private const val RESTATUS = PushConnect.TOKEN_PREFIX + "status-after-unlock"
    private const val ACCOUNTS = PushConnect.TOKEN_PREFIX + "accounts"
    private const val CHATS = PushConnect.TOKEN_PREFIX + "chats-"
    private const val PREFS = PushConnect.TOKEN_PREFIX + "prefs-"
    private const val TOLD = PushConnect.TOKEN_PREFIX + "told-"
    private const val TARGET = PushConnect.TOKEN_PREFIX + "target-"
    private const val ERRAND = PushConnect.TOKEN_PREFIX + "errand-"
    private const val LOOK = PushConnect.TOKEN_PREFIX + "look-"

    /** How many of a room's newest messages [look] reads. */
    private const val LOOK_ROWS = MentionNotices.ROWS

    /** How many rooms [search] reads. */
    private const val SEARCH_ROOMS = 30

    private fun now() = System.currentTimeMillis()

    /** How many incoming files [seen] keeps. */
    private const val SEEN_MAX = 64

    /** A row's key in [seen]: a room's under its bare JID, however the event named it. */
    private fun seenKey(acc: String, jid: String, ts: Long) = "$acc\u001f${jid.removeSuffix("?join")}\u001f$ts"

    /**
     * The chat `jid` was read up to `upTo` (libtacky's microseconds; 0 or
     * less: wholly): the `notify <Notify>` events parked for its account
     * ([parked]) that it covers go, so the flush does not post them.
     */
    internal fun readParked(parked: MutableList<JSONObject>, jid: String, upTo: Long) {
      val chat = PushConnect.chatKey(jid)
      parked.removeAll { n ->
        PushConnect.chatKey(n.optString("jid")) == chat && (upTo <= 0L || n.optLong("timestamp") <= upTo)
      }
    }

    private fun flag(v: Any?): Boolean = v == true || (v is Number && v.toInt() == 1) || v == "1"

    /**
     * Start the headless backend as the activity starts its own: the media
     * library, the call surface its call events go to, then the backend
     * over the app's store. "" when it started, else why not.
     */
    fun begin(ctx: Context): String {
      // HOME and TMPDIR before any native library or thread (NativeEnv).
      NativeEnv.prepare(ctx)
      MediaLibrary.load(ctx)
      CallsShell.get(ctx)
      NativeCalls.attach()
      // The screen's lock heard in a process with no activity too (a push's
      // run, Stay connected after a boot): its readable notices sealed and
      // its shortcuts dropped at the lock, as the activity's process does
      // (N3-2). Once per process, on the application context.
      DeviceLock.watch(ctx)
      return HeadlessBackend.start(ctx.dataDir.absolutePath, ctx.cacheDir.absolutePath)
    }
  }
}
