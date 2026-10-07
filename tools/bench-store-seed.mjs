/*
 * A realistic store for tools/bench-store.mjs: one account with a long
 * history and a full OMEMO table, written by the backend's own code.
 *
 *   node tools/bench-store-seed.mjs <out-dir> [messages] [sessions]
 *
 * The store is made under the wasm build's interpreter (worker/build/
 * tclboot.mjs, `make -C worker boot`), so the files are exactly what the
 * browser's backend writes and opens: `taco` creates accounts.db through
 * `account add`, the account's own store (data/<jid>.aps) is opened with
 * taco_store, which runs its schema, and the history and the ratchet rows
 * are then written straight into it with SQL, in the shapes
 * tackystorage.tcl's schema and the omemo module give them (chat_message
 * rows over 100 chats; the `module_state` rows under module `omemo` are
 * the ratchet library's own, an identity with 100 prekeys and a session to
 * each of 300 peer devices over the same 100 contacts). The default is
 * 50,000 messages and 300 sessions, about 50 MB.
 *
 * The result is a tree under <out-dir> -- config/, data/, cache/ -- as the
 * worker's /store holds it, and <out-dir>/manifest.json listing its files,
 * which the benchmark loads into the browser's IndexedDB in IDBFS's own
 * format before the page starts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import createBoot from '../worker/build/tclboot.mjs';

const out = process.argv[2];
const MESSAGES = Number(process.argv[3] ?? 50_000);
const SESSIONS = Number(process.argv[4] ?? 300);
const ACC = 'bench@example.test';
if (!out) {
    console.error('usage: node tools/bench-store-seed.mjs <out-dir> [messages] [sessions]');
    process.exit(2);
}

const log = [];
globalThis.bootReport = (line) => log.push(line);
const Module = await createBoot({
    locateFile: (file) => new URL(`../worker/build/${file}`, import.meta.url).pathname,
});
const evalTcl = async (script) => {
    await Module.ccall('boot_eval', 'number', ['string'], [script], { async: true });
    const last = log.at(-1) ?? '';
    if (!last.startsWith('ok')) throw new Error(`tcl: ${last}`);
    return last.slice(3);
};

if (Module.ccall('boot_init', 'number', [], []) !== 0) throw new Error(log.at(-1));
await evalTcl(`
    proc tacky_native_emit {json} {}
    namespace eval ::tacky {variable durable_by_host 1}
    source /tcl/bin/tacky-embed.tcl
    file mkdir /seed/config /seed/data /seed/cache
    tacky_embed_init -transient 0 -config-dir /seed/config -data-dir /seed/data -cache-dir /seed/cache \
        -media remote -transfer none
    ::tacky::core::wire::dispatch {["account","add",{"acc":"${ACC}"},1]}
    set ::tick 0; after 500 {set ::tick 1}; vwait ::tick
    ::tacky::backend destroy
`);

/*
 * The rows. Bodies are words from a fixed list so FTS has something to index;
 * raw_xml is a stanza of the size the client keeps.
 */
const t0 = Date.now();
await evalTcl(`
    package require tacky::core::storage
    set store [tacky_store %AUTO% -path /seed/data/${ACC}.aps]
    set acc [$store account_id ${ACC}]
    interp alias {} seed {} [$store db]
    set words {the a store message browser chat omemo reply room photo call tomorrow today evening
        meeting coffee train late ok thanks sure link file voice video sent read seen home work}
    expr {srand(7)}
    proc sentence {n} {
        global words
        set s {}
        for {set i 0} {$i < $n} {incr i} { lappend s [lindex $words [expr {int(rand()*[llength $words])}]] }
        join $s " "
    }
    seed transaction {
        set ts 1700000000000000
        for {set i 0} {$i < ${MESSAGES}} {incr i} {
            set chat "peer[expr {$i % 100}]@example.test"
            set body [sentence [expr {8 + int(rand()*24)}]]
            set from [expr {$i % 3 == 0 ? "${ACC}" : $chat}]
            set xml "<message xmlns='jabber:client' from='$from/res' to='$chat' type='chat' id='m$i'><body>$body</body><stanza-id xmlns='urn:xmpp:sid:0' id='s$i' by='${ACC}'/><origin-id xmlns='urn:xmpp:sid:0' id='o$i'/><markable xmlns='urn:xmpp:chat-markers:0'/><encryption xmlns='urn:xmpp:eme:0' namespace='eu.siacs.conversations.axolotl'/></message>"
            incr ts [expr {1000000 + int(rand()*60000000)}]
            seed eval {INSERT INTO chat_message (account_id, chat_jid, timestamp, from_jid, from_resource,
                    body, server_id, origin_id, raw_xml, encryption, sender_fp, remote_status)
                VALUES ($acc, $chat, $ts, $from, 'res', $body, ('s' || $i), ('o' || $i), $xml, 'omemo',
                    'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f', 'read')}
        }
    }
    # A real ratchet store, made by the library itself: our identity, and a
    # session to one device of each of ${SESSIONS} peers, each established
    # the way a first message to a contact establishes it (their bundle
    # learnt, a message encrypted to it). What the library journals is what
    # taco_omemo's Commit writes, row for row.
    package require tackyomemo
    set A [tacky::omemo::new ${ACC} 4242 100 [clock seconds]]
    tacky::omemo::set_device_list $A ${ACC} legacy 4242
    for {set i 0} {$i < ${SESSIONS}} {incr i} {
        set peer "peer[expr {$i % 100}]@example.test"
        set dev [expr {100000 + $i}]
        set P [tacky::omemo::new $peer $dev 1 [clock seconds]]
        lappend devs($peer) $dev
        tacky::omemo::set_device_list $A $peer legacy $devs($peer)
        tacky::omemo::set_bundle $A $peer $dev [tacky::omemo::bundle $P legacy]
        tacky::omemo::close $P
    }
    foreach peer [array names devs] {
        set out [tacky::omemo::encrypt $A legacy $peer "hello"]
        if {[dict get $out status] ne "ok"} { error "encrypt to $peer: $out" }
    }
    seed transaction {
        foreach rec [tacky::omemo::pending $A] {
            lassign $rec op key value
            if {$op eq "put"} {
                seed eval {INSERT OR REPLACE INTO module_state (account_id, module, key, value)
                    VALUES ($acc, 'omemo', $key, @value)}
            }
        }
    }
    tacky::omemo::pending_clear $A
    tacky::omemo::close $A
    seed eval {PRAGMA wal_checkpoint(TRUNCATE)}
    $store destroy
`);
console.log(`seeded ${MESSAGES} messages and ${SESSIONS} sessions in ${Date.now() - t0} ms`);

/* Out to the host, with the manifest the benchmark loads. */
const FS = Module.FS;
const files = [];
let bytes = 0;
const walk = (dir, rel) => {
    for (const name of FS.readdir(dir)) {
        if (name === '.' || name === '..') continue;
        const path = `${dir}/${name}`;
        const r = rel ? `${rel}/${name}` : name;
        const st = FS.stat(path);
        if (FS.isDir(st.mode)) {
            mkdirSync(join(out, r), { recursive: true });
            files.push({ path: r, dir: true, mode: st.mode });
            walk(path, r);
        } else {
            const data = FS.readFile(path);
            writeFileSync(join(out, r), data);
            files.push({ path: r, dir: false, mode: st.mode, size: data.length });
            bytes += data.length;
        }
    }
};
mkdirSync(out, { recursive: true });
walk('/seed', '');
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ account: ACC, messages: MESSAGES, sessions: SESSIONS, files }, null, 1));
for (const f of files) if (!f.dir) console.log(`  ${f.path}  ${f.size} bytes`);
console.log(`${bytes} bytes in ${files.filter((f) => !f.dir).length} files`);
process.exit(0);
