package provide aomemo 0.0

# OMEMO, absent -- except for the one command that is not OMEMO.
#
# The real extension is another-tcl-libs/aomemo over another-omemo and
# libomemo-c; it needs OpenSSL under emcc, which is a build rather than a
# question. Until then every OMEMO command here refuses.
#
# The command list is `grep -rhoE 'aomemo(::[a-zA-Z0-9_]+)+' lib/` in
# another-tacky, so a call site that is not here gets "invalid command name",
# which is then the truth. Each is a proc and not only an ensemble -unknown,
# for the reason lib/stubs/rtc.tcl gives: every call site uses the qualified
# form, and -unknown never sees that.

namespace eval ::aomemo {
    # Named, unlike the ensemble's -unknown, because "OMEMO is not available"
    # on its own leaves you reading snit constructor traces to find out which
    # command a module could not do without.
    proc refuse {cmd args} {
        return -code error "aomemo::$cmd is not available in this build;\
            the aomemo extension has not been ported to wasm yet"
    }
    proc unknown {args} { refuse [lindex $args 1] }

    # `random N` is a CSPRNG, not OMEMO, and refusing it took the whole client
    # down: taco_mam's constructor asks for eight bytes to tag its queries with
    # and taco_calls for sixteen to name a call, so no account could be enabled
    # at all -- an OMEMO stack trace from a client that had not got as far as
    # connecting. It is only *in* aomemo because that is where the crypto
    # library already was; the real extension answers it with OpenSSL's
    # RAND_bytes (another-omemo/src/payload.c).
    #
    # /dev/urandom looks platform-dependent and here is not, because this file
    # has exactly one platform. It is staged into the Emscripten filesystem by
    # anotherim-js/worker/Makefile and cannot be loaded anywhere else, and
    # Emscripten creates /dev/urandom unconditionally as part of its default
    # devices, backed by `crypto.getRandomValues` in a browser and
    # `randomFillSync` under node. That is the platform's own generator -- the
    # same source Rust's `getrandom` reaches on this target -- not a stand-in
    # for one.
    #
    # Tcl itself offers no CSPRNG, so a genuinely portable answer would mean
    # exporting one from the Rust FFI, which every host already links. Worth
    # doing if this stub outlives its tree; not worth it for a file that exists
    # until aomemo is built for wasm.
    #
    # Two details in the body. It reads in a loop, because a short read from a
    # character device is legal and silently returning fewer bytes than asked
    # for is the kind of thing that weakens an id without failing anything. And
    # `::open`, `::read` and `::close` are qualified, which they have to be:
    # this namespace defines its own `open` and `close` among the commands it
    # refuses, and inside it those win over Tcl's. Unqualified, the first line
    # reads `aomemo::open /dev/urandom rb` and every caller is told OMEMO is
    # unavailable -- from a stack trace that never mentions this proc.
    proc random {n} {
        # Never fall back. A weaker generator that worked would be worse than
        # a build that stops: these bytes name calls and tag queries.
        if {![file exists /dev/urandom]} {
            return -code error "no /dev/urandom: this build has no CSPRNG"
        }
        set ch [::open /dev/urandom rb]
        try {
            set out ""
            while {[string length $out] < $n} {
                set chunk [::read $ch [expr {$n - [string length $out]}]]
                if {$chunk eq ""} {
                    return -code error "/dev/urandom returned nothing"
                }
                append out $chunk
            }
            return $out
        } finally {
            ::close $ch
        }
    }
}
namespace ensemble create -command ::aomemo -unknown ::aomemo::unknown -subcommands {}

# Everything that really is OMEMO. `random` is deliberately not in this list.
foreach _cmd {
    accept_identity blind_trust bundle bundle_failed bundles_node clear_cache
    close decrypt device_id devices_node encrypt fingerprint has_device_list
    heal maintain media_decrypt media_encrypt new open own_device_list
    peer_devices pending pending_clear profile_from_namespace
    profile_namespace restore restore_finish set_blind_trust set_bundle
    set_device_list set_trust trust
} {
    proc ::aomemo::$_cmd {args} [list ::aomemo::refuse $_cmd]
}
unset _cmd
