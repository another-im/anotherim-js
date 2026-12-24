/**
 * Lines of every kind the app's log holds, with made-up people in them
 * (test/report.test.ts): the shapes are those of the log calls in libtacky,
 * the shells and the page, the writer as real logs have it
 * (`::tacky::backend.client(account).module`, `::oo::ObjN::module`). `PLANTED` is all that must not come through.
 */
import type { Known } from '../src/state/report.js';

export const KNOWN: Known = {
    accounts: ['rosalind@quill.example', 'work.r@büro.example'],
    rooms: ['gardeners@conference.quill.example', 'tea@muc.thistle.example', 'telegram-group-77@tg.quill.example'],
    jids: ['ottoline@quill.example', 'fennimore@thistle.example', 'alice\\40quarry.example@gw.quill.example', '4930123456@tg.quill.example'],
    names: [
        ['Ottoline Vantongeren', 'ottoline@quill.example'],
        ['Fennimore', 'fennimore@thistle.example'],
        ['Allotment Gossip', 'gardeners@conference.quill.example'],
        ['Rosalind', 'rosalind@quill.example'],
        ['Jean-Luc', ''],
        ['Анна Петровна', ''],
        ['Rosalinds-ThinkPad', ''],
        ['Choir practice', ''],
        ['Test', ''],
        ['room', ''],
        ['ok', ''],
        ['42', ''],
    ],
};

/** Never in a report, in any case of letters. */
export const PLANTED = [
    'rosalind', 'work.r', 'büro', 'xn--bro-hoa', 'quill', 'gardeners', 'thistle', 'telegram-group-77', 'ottoline', 'vantongeren', 'fennimore', 'quarry', '4930123456',
    'allotment', 'gossip', 'jean', 'анна', 'петровна', 'thinkpad', 'choir', 'nettlecombe', 'wisteria', 'marmalade', 'hunter2', 'correct horse', 'sekrit', 'holiday-photo', 'holiday photo',
    '192.0.2.17', '198.51.100.4', '2001:db8', 'fe80::1', '+49 30', '555 0147', 'deadbeefcafe', 'MIIBIjAN', 'eyJhbGci', '59.43696', 'topic-abc', 'zebra',
];

const T = '[2026-12-24 04:35:00.123';

export const CORPUS = [
    // libtacky, its calls' own shapes
    `${T} info] ::tacky::backend.client(rosalind@quill.example).bookmarks: gardeners@conference.quill.example: the join failed (not-authorized); joining again in 30 s`,
    `${T} info] ::tacky::backend.client(rosalind@quill.example).pins: shared pin of 1766543210123456 in gardeners@conference.quill.example from gardeners@conference.quill.example/Fennimore dropped: the message came sealed, the marker did not`,
    `${T} error] ::oo::Obj31::media: Dropping avatar from 'ottoline@quill.example' at https://upload.quill.example/a/b?sig=sekrit: not the image deadbeefcafe0123456789abcdef0123456789ab`,
    `${T} info] ::oo::Obj31::media: bob: 4 fetches already in flight to fennimore@thistle.example/Nettlecombe phone; not asking for sha1+deadbeefcafe@bob.xmpp.org`,
    `${T} info] ::tacky::backend.client(rosalind@quill.example).conn: certificate AA:BB:CC:DD:EE:FF:00:11:22:33 pinned for quill.example (upload.quill.example)`,
    `${T} info] ::tacky::backend.client(rosalind@quill.example).conn: the account's connections now go through socks5://wisteria:hunter2@198.51.100.4:9050`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: privacy: read_receipts is now "marmalade" for this account, as device 1234567890 set it`,
    `${T} warning] ::oo::Obj204::backend.client(rosalind@quill.example).conn: blocking: quill.example refused the add of ottoline@quill.example fennimore@thistle.example: Sorry Rosalind, wisteria`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: matrixrtc: a ring in telegram-group-77@tg.quill.example from @alice:quarry.example, who is in no call, ignored`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: matrix: an Olm message from an unknown device of @alice:quarry.example !roomabc:quarry.example #lounge:quarry.example`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: extdisco: no credentials for turn:turn.quill.example`,
    `${T} warning] ::oo::Obj31::media: bookmarks: autojoin of destroyed tea@muc.thistle.example not cleared: couldn't open socket: host is unreachable (198.51.100.4)`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: connecting to 192.0.2.17:5222 and [2001:db8::17]:5223 via fe80::1%wlan0`,
    `${T} debug] ::libdatachannel: candidate:1 1 UDP 2122317823 192.0.2.17 51234 typ host raddr 2001:db8:0:0:0:0:0:17 ufrag sekrit`,
    `${T} error] ::oo::Obj204::backend.client(rosalind@quill.example).conn: rpc failed: can't read "body(ottoline@quill.example)": no such element in array\n    while executing\n"$self Publish -jid ottoline@quill.example -name {Ottoline Vantongeren} -body {See you at Nettlecombe, Rosalind}"\n    (procedure "Publish" line 3)\n    invoked from within\n"::tacky::client1.nick Set Jean-Luc"`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: vcard fn {Ottoline Vantongeren} nick 'Jean-Luc' note "Lives in Wisteria Lane" tel +49 30 555 0147`,
    // stanzas
    `${T} debug] ::tacky::backend.client(rosalind@quill.example).conn: Unknown stanza\n<message xmlns='jabber:client' from='gardeners@conference.quill.example/Fennimore' to='rosalind@quill.example/Rosalinds-ThinkPad' type='groupchat' id='deadbeefcafe-17'><body>Meet Ottoline at Nettlecombe\nat ten, not allowed to be late &lt;b&gt; &amp; bring marmalade</body><occupant-id xmlns='urn:xmpp:occupant-id:0' id='topic-abc-17'/><delay xmlns='urn:xmpp:delay' stamp='2026-12-24T01:00:00Z' from='conference.quill.example'>Rosalind</delay></message>`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: iq\n<iq to="rosalind@quill.example/Rosalinds-ThinkPad" type="result" id="zebra1"><query xmlns="jabber:iq:roster"><item jid="ottoline@quill.example" name="Ottoline Vantongeren" subscription="both"><group>Choir practice</group></item></query></iq>`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: cut short\n<message from='ottoline@quill.example' to='rosalind@quill.example'><body>the connection was closed by Wisteria and Ottol`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: cut in a tag\n<iq from='ottoline@quill.example' type='get'/><presence from='fennimore@thistle.example/Nettlecombe`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: got "<message from=\\"ottoline@quill.example\\"><body>marmalade \\u0410\\u043d\\u043d\\u0430</body></message>"`,
    `and the tail of Fennimore's body from the file before: marmalade</body></message>`,
    // JSON, dicts, frames
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: {"event":"message","acc":"rosalind@quill.example","jid":"ottoline\\u0040quill.example","body":"not allowed","name":"Ottoline Vantongeren","file_name":"holiday-photo.jpg","n":3}`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: row {jid ottoline@quill.example name {Ottoline Vantongeren} body {not sent} topic topic-abc}`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: escaped alice%40quarry.example and ottoline%2540quill.example and alice\\40quarry.example@gw.quill.example and alice\\40quarry.example`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: wide ottoline＠quill．example and otto\u200bline@qu\u00adill.example and ot\u202etoline@quill。example`,
    `${T} debug] ::oo::Obj204::backend.client(rosalind@quill.example).conn: idn work.r@büro.example and work.r@xn--bro-hoa.example at BÜRO.example and QUILL.EXAMPLE.`,
    // the page
    `${T} debug] frontend.trace: [media] want: starting url=https://upload.quill.example/s3cr/holiday-photo.jpg auto=true mime=image/jpeg name=holiday photo of Ottoline.jpg bytes=48213`,
    `${T} warning] frontend: room invite: gardeners@conference.quill.example not accepted: Allotment Gossip is members only`,
    `${T} error] frontend.console: chat list not read: TypeError: undefined is not a function at https://tauri.localhost/assets/index-Ab12Cd34.js:12:345`,
    `${T} warning] frontend.webapp: [webapp Wisteria Wallet] error navigation https://wallet.zebra.example/pay/77 502: Rosalind's session eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln failed`,
    // Android's shell
    `${T} info] shell.android: push: the app is in front, its live session tells of it`,
    `${T} info] shell.android: notice: posted (alert, readable, acc #HASH1 chat #HASH2)`,
    `${T} warning] shell.android: registration failed: https://ntfy.zebra.example/topic-abc?up=1`,
    `${T} warning] shell.android: save failed: java.io.IOException: /storage/emulated/0/Download/holiday-photo.jpg: open failed: EACCES (Permission denied) at FileHandout.saveFile:34 < MainActivity.saveFile:1606`,
    // paths, files, keys, places, numbers
    `${T} warning] ::oo::Obj204::backend.client(rosalind@quill.example).conn: cannot write /home/rosalind/.cache/anotherim/tacky.log or C:\\Users\\Rosalind\\AppData\\holiday-photo.png or ~/Nettlecombe/notes.txt: permission denied`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: key MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA and deadbeefcafe0123456789abcdef and token=sekrit password: hunter2`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: geoloc lat 59.43696 lon=24.75353 locality Nettlecombe`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: sent to +49 30 555 0147 and (030) 555 0147 and 4930123456 and tel:+4930555014799`,
    `${T} info] ::oo::Obj204::backend.client(rosalind@quill.example).conn: joined as Test; joined as room; nick Jean-Luc; Jean Luc's phone; ROSALIND; Анна Петровна; rosalind_phone; Fennimore2`,
    `Rosalind wrote a line of her own with no head`,
];
