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
# Neither of the two left is a port, and `acurl` is now not a binding either.
# The decision of 2026-09-18 is that a browser uses what a browser has, and
# that was first read as "reimplement acurl over fetch" -- which is a libcurl
# shape (tokens, progress prefixes, result dicts) drawn around an API that has
# none of it, staged through a filesystem a browser does not have, to move
# bytes the page was already holding.
#
# So the seam moved instead. `message uploadSlot` and `file slot` answer the
# half of a transfer that is XMPP -- disco, and the XEP-0363 IQ -- and the page
# does the PUT, the GET, the XEP-0454 crypto and the caching with its own HTTP
# and its own WebCrypto (another-im-js/ui/src/protocol/{http,media}.ts). Nothing
# in taco's file module runs in a browser except `slot`, which touches no
# extension at all, and this stand-in is what it goes on requiring at load.
#
# The a/v extensions -- `rtc`, `rtcma`, `rtcmv`, already stubbed by
# another-tacky/lib/stubs -- went the way acurl did: the worker starts taco
# with `-media remote`, calls.tcl then hands the SDP to the page instead of
# to libdatachannel, and the upstream stubs stay in place with nothing
# reaching them (PROJECT.md 10.36).
#
# `aomemo` was the third, and was always the odd one out: it is the ratchet,
# and nothing in a browser replaces it. It is now compiled -- OpenSSL,
# libomemo-c and another-omemo all under emcc, registered from src/tacky.c --
# so it is no longer staged here. That is the whole of what retiring a stub
# takes; nothing else in this file or in Tacky changed.
#
# `axcrypto` went the way aomemo did (2026-09-23). It was staged here as
# permanent, on the reading that it only ever decrypts fpushEncrypted for a
# native process an OS push woke; then the registration hashcash
# (mod_registry_pow) moved into it too, and a browser registers accounts.
# Its Rust half moved off aws-lc onto RustCrypto so it compiles under emcc,
# and the extension is now registered from src/tacky.c.
#
# Every command in every stub here refuses. A stub that returned a plausible
# value would turn a missing feature into corrupt state somewhere downstream
# (PROJECT.md 2.4) -- an OMEMO stub that "encrypted" by returning the
# plaintext is the example that writes itself, and the reason that one had to
# become real rather than better.
set dir [file dirname [info script]]
foreach {pkg file} {
    acurl    acurl.tcl
    tclwuffs tclwuffs.tcl
} {
    package ifneeded $pkg 0.0 [list source [file join $dir $file]]
}
