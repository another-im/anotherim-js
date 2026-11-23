# This client's Flatpak image: flatpak and flatpak-builder, nothing else.
# Driven by docker/run.sh (the `flatpak` profile, anotherim-js-build:flatpak)
# for `make bundle-flatpak`, which runs flatpak/build.sh in it.
#
# Everything the bundle is built from comes from elsewhere: the GNOME sdk,
# its rust-stable and node22 extensions are installed by docker/flatpak.sh at
# run time into a user installation under build/.flatpak (cached between
# runs, and held to flatpak/runtime.pin there), and the sources flatpak/build.sh
# hands flatpak-builder are written from this checkout by
# tools/flatpak-sources.py. So the image stays small and the runtime is not
# baked in at whatever commit flathub served the day the image was built.
#
# flatpak-builder sandboxes every build step with bubblewrap, which needs
# user namespaces inside the container: the Makefile runs this image with
# --privileged (rootless podman: privileged within the user's own namespace
# only), and flatpak/build.sh passes --disable-rofiles-fuse, as there is no
# /dev/fuse.
#
# Pinned by digest, as docker/web.Dockerfile is.
FROM docker.io/library/debian:trixie-slim@sha256:d7e12182ce18b85b93007c1dedf31f2d29e01ccf3182cc4017c709b6259bc132

ENV DEBIAN_FRONTEND=noninteractive

# git for flatpak/build.sh's SOURCE_DATE_EPOCH and flatpak-builder's own use,
# python3 and make for tools/flatpak-sources.py (which reads the backend's
# pins through its make), ccache for --ccache, xz/zstd and
# patch for the sources flatpak-builder unpacks, elfutils for the eu-strip
# and eu-elfcompress it runs on the binaries after the build, gpg and
# gpg-agent for the signed commits of `make flatpak-repo` (docs/flatpak.md).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        flatpak flatpak-builder ca-certificates git make python3 ccache \
        xz-utils zstd patch curl bzip2 unzip appstream elfutils gpg gpg-agent \
    && rm -rf /var/lib/apt/lists/*
