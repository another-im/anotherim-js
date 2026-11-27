# native.tcl -- the native half of tools/e2e-web-mls: romeo (a member of
# juliet's rooms) and, when a scenario asks, juliet's second device, both
# on libtacky's own client, while juliet is the web build in a real
# Chromium (browser.mjs). browser.mjs drives: it writes web.cmd.N (a JSON
# list: the command's name and its arguments), this side runs it and
# writes native.res.N (JSON {"ok": value} or {"error": words}). It ends
# when web.done appears. Run by inside.sh as libtacky's integration runner
# runs a suite.
package require tcltest
namespace import ::tcltest::*
package require tacky::testhelpers::integration
package require tacky::driver
package require tacky::xmpp::client

testConstraint mlsBuilt [expr {![catch {package require tacky::mls}]}]

namespace eval ::test::wmweb {
    variable HOST example.local
    variable TIMEOUT 30000
    variable R romeo@example.local
    variable STATE $::env(WM_STATE)
    variable NSM https://ns.another.im/mls/1
    variable Seq 0
    variable Twin ""
    variable J tacky::core::json

    proc settle {ms} {
        set v [namespace current]::_settle[incr [namespace current]::Seq]
        set $v 0
        after $ms [list set $v 1]
        vwait $v
    }
    proc waitUntil {script {ms 30000}} {
        set deadline [expr {[clock milliseconds] + $ms}]
        while {[clock milliseconds] < $deadline} {
            if {[uplevel 1 [list expr $script]]} { return 1 }
            settle 150
        }
        return 0
    }
    proc c {who} {
        variable R
        variable Twin
        if {$who eq "twin"} {
            if {$Twin eq ""} { error "no twin (twin_up first)" }
            return $Twin
        }
        return [tacky client $R]
    }
    # `mux ARGS` as WHO: the answer, or an error with the service's words.
    proc mux {who args} {
        variable TIMEOUT
        set v [namespace current]::_m[incr [namespace current]::Seq]
        set $v ""
        [c $who] mux {*}$args \
            -command [list apply {{v r} { set $v [list ok $r] }} $v] \
            -onerror [list apply {{v e} { set $v [list error $e] }} $v]
        wait_var $v $TIMEOUT
        lassign [set $v] how r
        if {$how ne "ok"} { error "mux [lindex $args 0]: $r" }
        return $r
    }
    proc status {who ch} {
        variable R
        if {$who eq "twin"} { return [[c twin] mls channel_status -jid $ch] }
        tacky mls channel_status -acc $R -jid $ch
    }
    proc state {who ch} { dict getdef [status $who $ch] state "" }
    proc said {who chat} {
        lmap m [dict get [[c $who] message messagestore get latest $chat 200] messages] {
            ::test::helpers::msgText $m
        }
    }

    # -- the commands browser.mjs sends ----------------------------------
    proc cmd_ping {} { return pong }
    proc cmd_join_room {who room token} {
        set got [mux $who join -room $room -token $token -nick $who]
        if {$who ne "twin"} {
            variable R
            tacky bookmarks item -acc $R -jid $room -autojoin 1
        }
        return ok
    }
    # Into a channel's group (the app's way: mls channel_join); its state after.
    proc cmd_join_channel {who ch {ms 60000}} {
        variable R
        # A member's room join joins the room's MLS channels by itself: a
        # second channel_join then would re-commit (a new leaf) after the
        # writer may have sealed to the old one. Only when it does not come.
        if {$who ne "twin" && [waitUntil {[::test::wmweb::state $who $ch] in {ready verifying}} 8000]} {
            waitUntil {[::test::wmweb::state $who $ch] eq "ready"} $ms
            return [status $who $ch]
        }
        if {$who eq "twin"} {
            [c twin] mls channel_join -jid $ch
        } else {
            tacky mls channel_join -acc $R -jid $ch
        }
        waitUntil {[::test::wmweb::state $who $ch] eq "ready"} $ms
        return [status $who $ch]
    }
    proc cmd_status {who ch} { status $who $ch }
    # Wait until TEXT is among WHO's rows of CH (decrypted): ok, else an error with what is there.
    proc cmd_wait_text {who ch text {ms 60000}} {
        if {![waitUntil {$text in [::test::wmweb::said $who $ch?join] || $text in [::test::wmweb::said $who $ch]} $ms]} {
            error "never saw '$text' in $ch: [said $who $ch?join] / [said $who $ch]; [status $who $ch]"
        }
        return ok
    }
    proc cmd_send {who ch text} {
        variable R
        if {$who eq "twin"} {
            [c twin] message send -chat $ch?join -body $text
        } else {
            tacky message send -acc $R -chat $ch?join -body $text
        }
        return ok
    }
    # WHO writes N lines into the room's lobby, one each MS, in the background (the creator's pushes).
    proc cmd_spam {who room n ms} {
        variable R
        for {set i 1} {$i <= $n} {incr i} {
            after [expr {$i * $ms}] [list catch [list tacky message send -acc $R -chat $room -body "lobby noise $i"]]
        }
        return ok
    }
    # juliet's second device (another resource, its own OMEMO and MLS device).
    proc cmd_twin_up {} {
        variable HOST
        variable Twin
        if {$Twin ne ""} { return ok }
        set dir [file tempdir tacky-wm-twin]
        set Twin [tacky_client [namespace current]::twin2 -username juliet \
            -password julietpass -host $HOST -resource twin-[clock microseconds] -owner ::tacky \
            -cache-dir [file join $dir cache] -data-dir [file join $dir data] \
            -store-path [file join $dir juliet.db] -rawkey [string repeat t 32] \
            -core [tacky::xmpp::session::core_open] {*}[server_args]]
        $Twin connect
        if {![waitUntil {[jid resource [$Twin cget -jid]] ne "" && [$Twin conn isReady]} 30000]} { error "twin never connected" }
        if {![waitUntil {[$Twin omemo device_id] != 0} 30000]} { error "twin has no OMEMO device" }
        return ok
    }
    # The twin makes an MLS channel in ROOM (as the app's New channel does) and, with JOIN, its group.
    proc cmd_create_channel {who room slug name join} {
        variable NSM
        set ch [dict get [lindex [dict get [mux $who create_channel -room $room -slug $slug -name $name -kind text \
            -requires [list $NSM]] channels] 0] jid]
        if {$join} {
            if {$who eq "twin"} { [c twin] mls channel_join -jid $ch } else { variable R; tacky mls channel_join -acc $R -jid $ch }
            waitUntil {[::test::wmweb::state $who $ch] eq "ready"} 60000
        }
        return [string tolower $ch]
    }

    proc reply {n how value} {
        variable STATE
        variable J
        set body [${J}::object $how [${J}::string $value]]
        set f [open $STATE/native.res.$n.tmp w]
        fconfigure $f -encoding utf-8
        puts -nonewline $f $body
        close $f
        file rename -force $STATE/native.res.$n.tmp $STATE/native.res.$n
    }
    proc serve {} {
        variable STATE
        variable J
        set n 1
        while {![file exists $STATE/web.done]} {
            if {![file exists $STATE/web.cmd.$n]} { settle 150; continue }
            set f [open $STATE/web.cmd.$n]
            fconfigure $f -encoding utf-8
            set raw [read $f]
            close $f
            set argv [${J}::parse $raw]
            set name [lindex $argv 0]
            puts "    native: cmd $n $argv"
            if {[info commands [namespace current]::cmd_$name] eq ""} {
                reply $n error "no command $name"
            } elseif {[catch {cmd_$name {*}[lrange $argv 1 end]} r]} {
                puts "    native: cmd $n failed: $r"
                reply $n error $r
            } else {
                reply $n ok $r
            }
            incr n
        }
    }

    test wm-web-native {romeo (and juliet's second device) beside the web build, as browser.mjs asks} -constraints mlsBuilt -setup {
        server_tacky
        variable R
        variable HOST
        tacky account add -acc $R -password romeopass -domain $HOST -username romeo
        tacky account enable -acc $R
        wait_events [list [list message <CatchupDone> -acc $R -jid ""]] $TIMEOUT
        waitUntil {[[tacky client $R] omemo device_id] != 0}
    } -body {
        variable STATE
        close [open $STATE/native.up w]
        serve
        return done
    } -cleanup {
        variable Twin
        if {$Twin ne ""} { catch {$Twin destroy} }
        server_tacky_destroy
    } -result done
}
cleanupTests
