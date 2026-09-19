package provide axcrypto 0.0

# fpush envelope crypto, absent -- and permanently, unlike acurl/tclwuffs.
#
# fpushEncrypted only ever arrives out-of-band of a live session, via APNs/FCM
# waking a native process (ROADMAP-another-tacky.md #13); a browser tab is
# never woken that way, so taco_push's disco#info/enable/disable wire contract
# runs the same in a browser as anywhere else, but nothing here ever calls
# generate_keypair or fpush_decrypt. This is not staged for retirement the way
# acurl/tclwuffs are: there is no browser port to finish, because there is
# nothing for a browser to decrypt.
namespace eval ::axcrypto {
    proc unknown {args} {
        return -code error "fpush envelope crypto is not available in this build;\
            axcrypto does not exist in a browser (ROADMAP-another-tacky.md #13)"
    }
}
namespace ensemble create -command ::axcrypto -unknown ::axcrypto::unknown -subcommands {}

foreach _cmd {generate_keypair fpush_decrypt} {
    proc ::axcrypto::$_cmd {args} [list ::axcrypto::unknown]
}
unset _cmd
