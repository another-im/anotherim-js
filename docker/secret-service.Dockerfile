# Two Secret Service daemons for tools/secret-service-test.sh (make
# test-secret-service): KWallet's ksecretd, which refuses bytes that are not
# UTF-8 under a text content type (issue #198), and gnome-keyring, which
# takes anything; dbus for a session bus; and what the shell's library test
# binary, built in the web image, needs to load (WebKitGTK 4.1 and GTK 3,
# libsoup 3, the a/v libraries it links). Fedora 43: KWallet 6.30, gnome-keyring 48.
FROM registry.fedoraproject.org/fedora:43@sha256:94622fc51eb4f9d5245d802b5cfe0324425fe40531ce28f520f0c06ead472d82
RUN dnf -y install --setopt=install_weak_deps=False \
        kf6-kwallet gnome-keyring dbus-daemon dbus-tools python3 \
        webkit2gtk4.1 gtk3 libsoup3 \
    && dnf clean all
