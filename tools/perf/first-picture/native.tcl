# native.tcl -- the native half of tools/perf/first-picture: the senders
# (romeo, test) on libtacky's own client, each a contact of juliet's (made so
# here through a native juliet signed in once and then switched off), while
# juliet is the web build in a real browser (browser.mjs). browser.mjs drives
# it as tools/e2e-web-mls does: web.cmd.N (a JSON list) -> native.res.N.
package require tcltest
namespace import ::tcltest::*
package require tacky::testhelpers::integration
package require tacky::driver
package require tacky::xmpp::client

namespace eval ::test::fp {
    variable HOST example.local
    variable TIMEOUT 30000
    variable J juliet@example.local
    variable SENDERS {romeo@example.local romeopass test@example.local testpass}
    variable STATE $::env(FP_STATE)
    variable PICS $::env(FP_PICS)
    variable Seq 0
    variable JS tacky::core::json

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
            settle 100
        }
        return 0
    }

    # How many of $acc's rows in $chat carry a file whose url is in.
    proc landed {acc chat} {
        set n 0
        foreach m [dict get [[tacky client $acc] message messagestore get latest $chat 400] messages] {
            foreach a [dict getdef $m content attachments {}] {
                if {[dict getdef $a url ""] ne ""} { incr n }
            }
        }
        return $n
    }

    proc cmd_ping {} { return pong }

    # $path uploaded as it is (no encryption) by client $c: its https url.
    proc upload {c path} {
        variable TIMEOUT
        set var [namespace current]::_up[incr [namespace current]::Seq]
        set $var ""
        $c file upload -id up[clock microseconds] -path $path -encrypt 0 \
            -command [list apply {{var url} { set $var [list ok $url] }} $var] \
            -onerror [list apply {{var m} { set $var [list error $m] }} $var]
        wait_var $var 120000
        lassign [set $var] ok url
        if {$ok ne "ok"} { error "upload: $url" }
        return $url
    }

    # Until $from knows at least $n OMEMO devices of juliet (the web one among them).
    proc cmd_devices {from n} {
        variable J
        if {![waitUntil {[llength [[tacky client $from] omemo device_list -jid $J]] >= $n} 60000]} {
            error "$from knows [llength [[tacky client $from] omemo device_list -jid $J]] of juliet's devices"
        }
        return [llength [[tacky client $from] omemo device_list -jid $J]]
    }

    # $from sends the pictures of manifest.tsv (name mime w h omemo thumb-file
    # thumb-w thumb-h), one after another, each once it went up; how long it took.
    proc cmd_send {from {tag ""}} {
        variable J
        variable PICS
        set t0 [clock milliseconds]
        set c [tacky client $from]
        set f [open $PICS/manifest.tsv]
        set rows [split [string trim [read $f]] \n]
        close $f
        set before [landed $from $J]
        set i 0
        foreach row $rows {
            lassign [split $row \t] name mime w h omemo thumbFile tw th
            $c omemo set_enabled -jid $J -value $omemo
            set thumb ""
            if {$thumbFile ne "-"} {
                set tf [open $PICS/$thumbFile rb]
                set thumb "data:image/jpeg;base64,[binary encode base64 [read $tf]]"
                close $tf
            }
            # A copy per send, so two senders never share a path the backend holds.
            set path [file join [::tcltest::temporaryDirectory] fp-[pid]-$from-$tag-$name]
            file copy -force $PICS/$name $path
            set common [list -chat $J -name $name -mime $mime -width $w -height $h \
                -thumb $thumb -thumb-width $tw -thumb-height $th]
            if {$omemo} {
                # Under OMEMO: the backend encrypts and uploads (aesgcm://).
                $c message send_file {*}$common -path $path
            } else {
                # In the clear: an https:// share of the bytes as they are.
                $c message send_file {*}$common -url [upload $c $path] -size [file size $path]
            }
            incr i
            if {![waitUntil {[::test::fp::landed $from $J] >= $before + $i} 120000]} {
                error "$from: $name never went up ([landed $from $J] of [expr {$before + $i}])"
            }
            set last [lindex [dict get [$c message messagestore get latest $J 1] messages] end]
            puts "    native: $name omemo=$omemo -> [string range [dict get [lindex [dict getdef $last content attachments {}] 0] url] 0 9]... enc=[dict getdef $last encryption {}]"

        }
        return [expr {[clock milliseconds] - $t0}]
    }

    proc reply {n how value} {
        variable STATE
        variable JS
        set body [${JS}::object $how [${JS}::string $value]]
        set f [open $STATE/native.res.$n.tmp w]
        fconfigure $f -encoding utf-8
        puts -nonewline $f $body
        close $f
        file rename -force $STATE/native.res.$n.tmp $STATE/native.res.$n
    }
    proc serve {} {
        variable STATE
        variable JS
        set n 1
        while {![file exists $STATE/web.done]} {
            if {![file exists $STATE/web.cmd.$n]} { settle 100; continue }
            set f [open $STATE/web.cmd.$n]
            fconfigure $f -encoding utf-8
            set raw [read $f]
            close $f
            set argv [${JS}::parse $raw]
            set name [lindex $argv 0]
            puts "    native: cmd $n $argv"
            if {[info commands [namespace current]::cmd_$name] eq ""} {
                reply $n error "no command $name"
            } elseif {[catch {cmd_$name {*}[lrange $argv 1 end]} r]} {
                puts "    native: cmd $n failed: $r"
                reply $n error $r
            } else {
                puts "    native: cmd $n -> $r"
                reply $n ok $r
            }
            incr n
        }
    }

    test fp-native {the senders beside the web build, as browser.mjs asks} -setup {
        server_tacky
        tacky setting set -key tls_ca_file -value [server_tls_ca]
        variable HOST
        variable J
        variable SENDERS
        tacky account add -acc $J -password julietpass -domain $HOST -username juliet
        set waits [list [list message <CatchupDone> -acc $J]]
        foreach {acc pass} $SENDERS {
            tacky account add -acc $acc -password $pass -domain $HOST -username [lindex [split $acc @] 0]
            lappend waits [list message <CatchupDone> -acc $acc]
        }
        foreach acc [list $J {*}[dict keys $SENDERS]] { tacky account enable -acc $acc }
        wait_events $waits $TIMEOUT
        foreach acc [dict keys $SENDERS] {
            server_befriend $acc $J
            server_await_both $acc $J
            waitUntil {[[tacky client $acc] omemo device_id] != 0}
        }
        # Juliet is the browser's from here on.
        tacky account disable -acc $J
    } -body {
        variable STATE
        close [open $STATE/native.up w]
        serve
        return done
    } -cleanup {
        server_tacky_destroy
    } -result done
}
cleanupTests
