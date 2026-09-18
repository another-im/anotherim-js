package provide acurl 0.0

# HTTP, absent -- for now, and only for now.
#
# libcurl is not being ported. The browser has its own HTTP, and the decision
# (2026-09-18) is to use it: `acurl::request` is a handful of commands and a
# result dict, and `fetch` with an upload progress callback covers XEP-0363
# exactly. So the replacement here is a binding over the platform, not a C
# port, and it is small enough that it belongs with the file module's tests
# rather than beside a boot check -- which is why it is a stub today.
namespace eval ::acurl {
    proc unknown {args} {
        return -code error "HTTP is not available in this build;\
            acurl has not been reimplemented over fetch yet"
    }
}
namespace ensemble create -command ::acurl -unknown ::acurl::unknown -subcommands {}

foreach _cmd {request cancel} {
    proc ::acurl::$_cmd {args} [list ::acurl::unknown]
}
unset _cmd
