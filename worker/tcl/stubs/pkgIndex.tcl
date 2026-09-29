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
# None is left. `acurl` was staged here until 2026-09-25, when
# HTTP left Tacky altogether (TRANSFER.md): file.tcl requires no extension for
# its transfers any more but asks the taco's transfer object, and the worker's
# boot (web/tacky-worker.js) starts taco with `-transfer none`, so every
# transfer refuses at once.
#
# The decision of 2026-09-18 stands: a browser uses what a browser has, and
# the seam is the XMPP/HTTP line. `message uploadSlot` and `file slot` answer
# the half of a transfer that is XMPP -- disco, and the XEP-0363 IQ -- and the
# page does the PUT, the GET, the XEP-0454 crypto and the caching with its own
# HTTP and its own WebCrypto (another-im-web/ui/src/protocol/{http,media}.ts).
#
# The a/v extensions -- `rtc`, `rtcma`, `rtcmv`, already stubbed by
# another-tacky/lib/stubs -- went the way acurl did: the worker starts taco
# with `-media remote`, calls.tcl then hands the SDP to the page instead of
# to libdatachannel, and the upstream stubs stay in place with nothing
# reaching them (ROBOTS.md 10.36).
#
# `tackyomemo` was the third, and was always the odd one out: it is the ratchet,
# and nothing in a browser replaces it. It is now compiled -- OpenSSL,
# libomemo-c and tacky-omemo all under emcc, registered from src/tacky.c --
# so it is no longer staged here. That is the whole of what retiring a stub
# takes; nothing else in this file or in Tacky changed.
#
# `tclcrypto` (axcrypto until 2026-09-29) went the way tackyomemo did
# (2026-09-23). It was staged here as permanent, on the reading that it only
# ever decrypts fpushEncrypted for a native process an OS push woke; then the
# registration hashcash (mod_registry_pow) moved into it too, and a browser
# registers accounts. It is C over the same libcrypto as the ratchet now, and
# is registered from src/tacky.c.
#
# Every command in every stub here refuses. A stub that returned a plausible
# value would turn a missing feature into corrupt state somewhere downstream
# (ROBOTS.md 2.4) -- an OMEMO stub that "encrypted" by returning the
# plaintext is the example that writes itself, and the reason that one had to
# become real rather than better.
#
# `tclwuffs` was the last one staged here, as a refusing stub for thumbnails.
# It left with the extension itself (the user's ruling of 2026-09-29): Tacky
# no longer decodes or scales pictures, every host makes its own thumbnails
# from the bytes, and this page always did (ui/src/protocol/thumbs.ts with
# createImageBitmap and an OffscreenCanvas, the views' <img> with object-fit). Nothing requires it any
# more, so the list is empty; a future stand-in goes back into it.
set dir [file dirname [info script]]
foreach {pkg file} {} {
    package ifneeded $pkg 0.0 [list source [file join $dir $file]]
}
