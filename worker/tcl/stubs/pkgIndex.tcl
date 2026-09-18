# Stand-ins for the C extensions this browser build does not have yet.
#
# another-tacky/lib/stubs does the same for the a/v extensions, and this is the
# same idea one directory further out: `lib/taco/taco.tcl` sources every module
# unconditionally, and four of those modules `package require` an extension at
# their top level. Without a stand-in, `package require taco` fails on the
# first one and nothing at all can be measured.
#
# These live here rather than in another-tacky because they are a property of
# *this* build, not of the backend. When each is implemented it simply stops
# being staged (see the worker Makefile's fs rule) and nothing else changes.
#
# Neither of the two left is a port. The decision of 2026-09-18 is that a
# browser uses what a browser has: `acurl` becomes a binding over `fetch`, and
# the a/v extensions -- `rtc`, `rtcma`, `rtcmv`, already stubbed by
# another-tacky/lib/stubs -- become bindings over the browser's own WebRTC
# rather than libdatachannel under emcc.
#
# `aomemo` was the third, and was always the odd one out: it is the ratchet,
# and nothing in a browser replaces it. It is now compiled -- OpenSSL,
# libomemo-c and another-omemo all under emcc, registered from src/tacky.c --
# so it is no longer staged here. That is the whole of what retiring a stub
# takes; nothing else in this file or in Tacky changed.
#
# Every command in the two that remain refuses. A stub that returned a
# plausible value would turn a missing feature into corrupt state somewhere
# downstream (PROJECT.md 2.4) -- an OMEMO stub that "encrypted" by returning
# the plaintext is the example that writes itself, and the reason that one had
# to become real rather than better.
set dir [file dirname [info script]]
foreach {pkg file} {
    acurl    acurl.tcl
    tclwuffs tclwuffs.tcl
} {
    package ifneeded $pkg 0.0 [list source [file join $dir $file]]
}
