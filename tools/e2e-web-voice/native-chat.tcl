# native-chat.tcl -- the native half of tools/e2e-web-voice in its chat
# mode (run.sh WS_CHAT=1, lane VCJ): a MUX voice channel's chat
# (mux-voice-0 §12) between romeo, on libtacky's own client and never in
# the call, and juliet in the web build (chat.mjs), who opens the chat from
# the lobby, reads and writes it out of the call, then joins the call from
# the chat's header and goes on reading and writing in it. Every row OMEMO
# on both sides. The halves meet through files in $WS_STATE, as native.tcl
# and browser.mjs do.
package require tcltest
namespace import ::tcltest::*
package require tacky::testhelpers::integration
package require tacky::driver
package require tacky::xmpp::client

namespace eval ::test::wschat {
    variable D $::test::server::COMPONENT_DOMAIN
    variable TIMEOUT 20000
    variable R romeo@example.local
    variable J juliet@example.local
    variable ROOM wschat@$::test::server::COMPONENT_DOMAIN
    variable VC wschat.lounge@$::test::server::COMPONENT_DOMAIN
    variable STATE $::env(WS_STATE)
    variable Seq 0
    variable Up 0

    proc settle {ms} {
        set v [namespace current]::_settle[incr [namespace current]::Seq]
        set $v 0
        after $ms [list set $v 1]
        vwait $v
    }
    proc call {module args} {
        variable TIMEOUT
        variable R
        set v [namespace current]::_c[incr [namespace current]::Seq]
        set $v ""
        [tacky client $R] $module {*}$args \
            -command [list apply {{v r} { set $v [list ok $r] }} $v] \
            -onerror [list apply {{v e} { set $v [list error $e] }} $v]
        wait_var $v $TIMEOUT
        lassign [set $v] how r
        if {$how eq "error"} { error "$module [lindex $args 0]: $r" }
        return $r
    }
    proc waitUntil {script {ms 30000}} {
        set deadline [expr {[clock milliseconds] + $ms}]
        while {[clock milliseconds] < $deadline} {
            if {[uplevel 1 [list expr $script]]} { return 1 }
            settle 150
        }
        return 0
    }

    # -- the hand-over with chat.mjs ----------------------------------------
    proc say {name {text ok}} {
        variable STATE
        set f [open $STATE/native.$name.tmp w]
        puts -nonewline $f $text
        close $f
        file rename -force $STATE/native.$name.tmp $STATE/native.$name
        puts "    native: $name"
    }
    proc heard {name {ms 180000}} {
        variable STATE
        set end [expr {[clock milliseconds] + $ms}]
        while {[clock milliseconds] < $end} {
            if {[file exists $STATE/web.$name]} {
                set f [open $STATE/web.$name]
                set t [read $f]
                close $f
                puts "    web: $name"
                return [expr {$t eq "" ? "ok" : $t}]
            }
            if {[file exists $STATE/web.failed]} {
                set f [open $STATE/web.failed]
                set t [read $f]
                close $f
                error "the browser failed: $t"
            }
            settle 250
        }
        return ""
    }

    # -- the chat -----------------------------------------------------------
    # Whether romeo's OMEMO status of the chat lists juliet, the list complete.
    proc ready {} {
        variable R
        variable J
        variable VC
        if {[catch {tacky omemo room_status -acc $R -jid $VC} st]} { return 0 }
        if {[dict get $st member_list] ne "complete"} { return 0 }
        expr {$J in [lmap m [dict get $st members] { dict get $m jid }]}
    }
    # romeo's stored rows of the chat whose body is BODY.
    proc rows {body} {
        variable R
        variable VC
        lmap r [[tacky client $R] message messagestore rows $VC?join] {
            expr {[dict get $r body] eq $body ? $r : [continue]}
        }
    }
    # romeo's one row of BODY, waited for (not `read`, which `heard` uses): its encryption, "" when it never came (his rows said).
    proc readRow {body {ms 60000}} {
        variable R
        variable VC
        if {![waitUntil "\[llength \[[list ::test::wschat::rows $body]\]\] == 1" $ms]} {
            puts "    romeo's rows: [lmap r [[tacky client $R] message messagestore rows $VC?join] {
                list [dict get $r body] [dict get $r encryption] [dict get $r unreadable] }]"
            return ""
        }
        dict get [lindex [rows $body] 0] encryption
    }
    # Whether romeo is in the channel's call (a state joining or live): never, in this mode.
    proc inCall {} {
        variable R
        variable VC
        if {[catch {tacky groupcall get -acc $R -jid $VC} sts]} { return 0 }
        llength [lmap st $sts { expr {[dict getdef $st phase ""] in {joining live} ? $st : [continue]} }]
    }
    proc write {body args} {
        variable R
        variable VC
        tacky message send -acc $R -chat $VC?join -body $body {*}$args
    }

    proc up {} {
        variable Up
        variable R
        variable TIMEOUT
        if {$Up} return
        set Up 1
        server_tacky
        set user [lindex [split $R @] 0]
        tacky account add -acc $R -password ${user}pass -domain $::test::server::HOST -username $user
        tacky account enable -acc $R
        wait_events [list [list message <CatchupDone> -acc $R -jid ""]] $TIMEOUT
    }

    set common {
        -constraints {withServer}
        -setup { ::test::wschat::up }
    }

    test ws-chat-romeo-makes-the-room-and-its-voice-channels-chat \
        {romeo makes an open MUX room with a voice channel, whose #info says chat 1, and joins its chat (muc join) without its call; the browser is told where} \
        {*}$common -body {
            variable R
            variable D
            variable ROOM
            variable VC
            call mux create -service $D -slug wschat -name {Web chat} -public 1 -join_model open
            call mux create_channel -room $ROOM -slug lounge -name Lounge -kind voice
            call mux channels -room $ROOM
            set info [call muxvoice channel -jid $VC]
            tacky muc join -acc $R -jid $VC -nick romeo
            wait_events [list [list muc <Joined> -acc $R -jid $VC]] 20000
            say room "$ROOM $VC"
            list [dict getdef $info chat ""] [tacky muc is_joined -acc $R -jid $VC] [inCall]
        } -result {1 1 0}

    test ws-chat-juliet-opens-it-from-the-lobby-and-they-talk-out-of-the-call \
        {juliet joins the room in the browser, opens the voice channel's chat from the lobby's chat button (no call); romeo's words reach her, hers reach him, both OMEMO} \
        {*}$common -body {
            if {[heard chat-open] eq ""} { error "the browser never opened the chat" }
            set ok [waitUntil {[::test::wschat::ready]} 60000]
            write "hello from romeo, out of the call"
            say wrote-1
            set seen [heard read-1]
            set mine [readRow "hello from juliet, out of the call"]
            list $ok $seen $mine
        } -result {1 omemo omemo}

    test ws-chat-its-unread-follows-mentions \
        {juliet away from the chat: romeo's plain words count quietly (the room on mentions), his explicit mention of her counts as one} \
        {*}$common -body {
            if {[heard away] eq ""} { error "the browser never left the chat" }
            write "nobody in particular"
            say wrote-2
            set quiet [heard quiet]
            # A mention as a client sends one (XEP-0372 and XEP-0513, by her occupant): her nick in the words alone is none.
            write "juliet: are you there?" -mentions [list [dict create begin 0 end 6 uri xmpp:$::test::wschat::VC/juliet]]
            say wrote-3
            list $quiet [heard mentioned]
        } -result {{notify mentions unread 1 mentions 0} {unread 2 mentions 1}}

    test ws-chat-juliet-joins-the-call-from-the-chat-and-chats-on \
        {juliet joins the call from the chat's header (Join voice), puts its screen aside with Chat, and goes on reading and writing in the chat; romeo is never in the call} \
        {*}$common -body {
            variable R
            variable VC
            if {[heard in-call] eq ""} { error "the browser never joined the call" }
            write "and now you are in the call"
            say wrote-4
            set seen [heard read-4]
            set mine [readRow "writing from the call"]
            say done
            list $seen $mine [inCall]
        } -result {omemo omemo 0}
}

cleanupTests
