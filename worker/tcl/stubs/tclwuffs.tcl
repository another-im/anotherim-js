package provide tclwuffs 0.0

# Image decoding and scaling, absent. tclwuffs is first-party C over wuffs and
# stb (another-tcl-libs/tclwuffs) and is expected to compile under emcc as is.
# A browser can also do it with createImageBitmap and a canvas, which is the
# same trade the a/v and HTTP extensions now take -- use the platform rather
# than carry a port. Which way to go is a decision for whoever needs
# thumbnails, not for a boot check.
namespace eval ::wuffs {
    proc unknown {args} {
        return -code error "image decoding is not available in this build;\
            the tclwuffs extension has not been built for wasm yet"
    }
}
namespace ensemble create -command ::wuffs -unknown ::wuffs::unknown -subcommands {}

foreach _cmd {dims resize_bytes} {
    proc ::wuffs::$_cmd {args} [list ::wuffs::unknown]
}
unset _cmd
