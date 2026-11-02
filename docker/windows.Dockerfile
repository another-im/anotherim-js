# This client's Windows image: the Tauri shell cross-built for Windows x64
# (Rust's x86_64-pc-windows-gnu, the ABI of the backend's MinGW archive) and
# bundled as an NSIS installer, `make docker-windows`. Driven by
# docker/run.sh windows, which builds it as anotherim-js-build:windows.
#
# FROM the backend's own Windows image, libtacky's docker/windows.Dockerfile
# (libtacky/docker/, or the sibling ../libtacky's), which docker/run.sh builds
# first as anotherim-js-build:windows-base: Rocky 9 from the vault snapshot,
# Fedora's mingw64 toolchain, a native Tcl 9, xwin, and one pinned Rust with
# the windows-gnu std. The shell must be linked by the same Rust that built
# the archive's tacky-core (two stds in one link fail on a duplicate
# rust_eh_personality) and ship the libstdc++/libgcc/winpthread DLLs of the
# MinGW the archive was compiled with; deriving from that image is what
# makes both true by construction.
#
# What this layer adds, everything pinned by version and sha256:
#
#   node, npm        the UI (vite, tsc), from nodejs.org's release tarball:
#                    EL9's module streams are not in the vault snapshot's
#                    pinned form, the tarball is
#   makensis         NSIS 3.13 (the bundler's own pin since tauri-cli
#                    2.12.3), which the tauri CLI runs from PATH to build
#                    the installer on a Linux host. Not packaged for EL9
#                    (neither is scons), so the compiler is built from the
#                    source tarball and the stubs and plugins it prepends are
#                    the official zip's prebuilt Windows binaries
#   nsis_tauri_utils the NSIS plugin tauri's installer template calls, which
#                    the bundler would otherwise download at packaging time
#                    (tauri-bundler 2.10.4 pins v0.5.3 by SHA-1; staged here
#                    and copied into its tools cache by docker/tauri-windows.sh)
#   tauri-cli        2.12.4, `cargo install --locked --version`, the same pin as
#                    docker/web.Dockerfile
#   wine, Xvfb, 7z   the smoke run only (docker/smoke-windows.sh): unpack the
#                    installer and start its exe for a few seconds, headless.
#                    From EPEL, the one floating repo; none of them reaches
#                    the installer
#   installer.nsi    tauri-bundler's NSIS template, from the crate the CLI
#                    locks (tauri-cli 2.12.4 locks tauri-bundler 2.10.4) by
#                    crates.io's sha256: docker/tauri-windows.sh adds the
#                    finish page's "Start with Windows" box to a copy
#                    (src-tauri/windows/hooks.nsh) and hands that to tauri
#   jsign, a JRE     Authenticode signing on this Linux host, Azure Trusted
#                    Signing among its key stores (docker/windows-sign.sh);
#                    used only when signing variables are set. jsign's jar
#                    from its GitHub release by sha256, the JRE from the
#                    vault snapshot
ARG BASE=anotherim-js-build:windows-base
FROM ${BASE}

ARG NODE_VERSION=22.23.3
ARG NODE_SHA256=df450af89261115ef9f9e3830c3eeb2cc9213b63c720b1af623cb5dcbe2e02de
RUN curl -fsSL -o /tmp/node.tar.xz \
        https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz \
    && printf '%s  %s\n' "${NODE_SHA256}" /tmp/node.tar.xz | sha256sum -c - \
    && mkdir -p /opt/node \
    && tar xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 \
    && rm -f /tmp/node.tar.xz \
    && /opt/node/bin/node --version
ENV PATH=/opt/node/bin:$PATH

# NSIS as common.Dockerfile in the workspace builds it: scons from pip (a
# venv, versioned), makensis with SKIPSTUBS/SKIPPLUGINS, the data from the
# official zip under /usr/local/share/nsis. The tauri CLI removes NSISDIR
# from makensis's environment, and this makensis then looks for its data
# beside its own directory; docker/tauri-windows.sh puts a wrapper first on
# PATH that names the directory again.
ARG SCONS_VERSION=4.9.1
# PyPI's sha256 of its wheel and of its sdist: pip takes the one whose hash matches.
ARG SCONS_WHL_SHA256=d2db1a22eb6039e97cbbb0106f18f435af033d0aad190299c9688378e2810a5e
ARG SCONS_SDIST_SHA256=bacac880ba2e86d6a156c116e2f8f2bfa82b257046f3ac2666c85c53c615c338
ARG NSIS_VERSION=3.13
ARG NSIS_SRC_SHA256=a8ffe024602d46b6d766f9e1ce30c324ad2a24daeacd3efc2642d436a0c157ac
ARG NSIS_BIN_SHA256=ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8
RUN python3 -m venv /opt/scons \
    && printf 'scons==%s --hash=sha256:%s --hash=sha256:%s\n' "${SCONS_VERSION}" "${SCONS_WHL_SHA256}" "${SCONS_SDIST_SHA256}" > /tmp/scons.txt \
    && /opt/scons/bin/pip install --no-cache-dir --require-hashes -r /tmp/scons.txt \
    && base=https://downloads.sourceforge.net/project/nsis/NSIS%203/${NSIS_VERSION} \
    && curl -fsSL -o /tmp/nsis-src.tar.bz2 "$base/nsis-${NSIS_VERSION}-src.tar.bz2" \
    && curl -fsSL -o /tmp/nsis-bin.zip "$base/nsis-${NSIS_VERSION}.zip" \
    && printf '%s  %s\n%s  %s\n' \
        "${NSIS_SRC_SHA256}" /tmp/nsis-src.tar.bz2 \
        "${NSIS_BIN_SHA256}" /tmp/nsis-bin.zip | sha256sum -c - \
    && tar xjf /tmp/nsis-src.tar.bz2 -C /tmp \
    && cd /tmp/nsis-${NSIS_VERSION}-src \
    && /opt/scons/bin/scons -j"$(nproc)" \
        VERSION=${NSIS_VERSION} \
        SKIPSTUBS=all SKIPPLUGINS=all SKIPUTILS=all SKIPMISC=all \
        NSIS_CONFIG_CONST_DATA_PATH=no PREFIX=/usr/local install-compiler \
    && mkdir -p /usr/local/bin /usr/local/share/nsis \
    && mv /usr/local/makensis /usr/local/bin/makensis \
    && unzip -q /tmp/nsis-bin.zip -d /tmp/nsis-bin \
    && cp -r /tmp/nsis-bin/nsis-${NSIS_VERSION}/. /usr/local/share/nsis/ \
    && rm -rf /tmp/nsis-src.tar.bz2 /tmp/nsis-bin.zip /tmp/nsis-bin \
        /tmp/nsis-${NSIS_VERSION}-src /opt/scons \
    && NSISDIR=/usr/local/share/nsis makensis -VERSION
ENV NSISDIR=/usr/local/share/nsis

ARG NSIS_TAURI_UTILS_VERSION=0.5.3
ARG NSIS_TAURI_UTILS_SHA256=5ba143b5db4a87d32d6e7802e033330aae56cbceabe0d1e3ba41948385ad4709
RUN mkdir -p /opt/tauri-nsis \
    && curl -fsSL -o /opt/tauri-nsis/nsis_tauri_utils.dll \
        https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v${NSIS_TAURI_UTILS_VERSION}/nsis_tauri_utils.dll \
    && printf '%s  %s\n' "${NSIS_TAURI_UTILS_SHA256}" /opt/tauri-nsis/nsis_tauri_utils.dll | sha256sum -c - \
    && chmod -R a+rX /opt/tauri-nsis

# The tauri CLI into the image's CARGO_HOME (world-readable, on PATH);
# docker/run.sh points CARGO_HOME under build/ at run time.
ARG TAURI_CLI_VERSION=2.12.4
RUN CARGO_HOME=/opt/cargo cargo install --locked tauri-cli --version ${TAURI_CLI_VERSION} \
    && rm -rf /opt/cargo/registry /opt/cargo/git \
    && chmod -R a+rX /opt/cargo \
    && cargo tauri --version

RUN dnf -y --disablerepo='*' --enablerepo='vault-*' --enablerepo=epel install \
        wine xorg-x11-server-Xvfb xorg-x11-xauth p7zip p7zip-plugins \
    && dnf clean all
ENV WINEDEBUG=-all

# Last, so the layers above stay cached. TAURI_BUNDLER_VERSION moves with
# TAURI_CLI_VERSION: the one tauri-cli's Cargo.lock names.
ARG TAURI_BUNDLER_VERSION=2.10.4
ARG TAURI_BUNDLER_SHA256=ec436f80e3f9dc5f87e449652cc21fd546760b5ee6b4646cec30e95b68fd9104
ARG JSIGN_VERSION=7.1
ARG JSIGN_SHA256=cfb48b07fdd2ee199bfc9e71d8dccdde67a799c4793602e446c7a101be62b3c4
RUN curl -fsSL -o /tmp/tauri-bundler.crate \
        https://static.crates.io/crates/tauri-bundler/tauri-bundler-${TAURI_BUNDLER_VERSION}.crate \
    && printf '%s  %s\n' "${TAURI_BUNDLER_SHA256}" /tmp/tauri-bundler.crate | sha256sum -c - \
    && mkdir -p /opt/tauri-nsis \
    && tar xzf /tmp/tauri-bundler.crate -C /tmp \
    && cp /tmp/tauri-bundler-${TAURI_BUNDLER_VERSION}/src/bundle/windows/nsis/installer.nsi /opt/tauri-nsis/installer.nsi \
    && echo "${TAURI_BUNDLER_VERSION}" > /opt/tauri-nsis/installer.nsi.version \
    && rm -rf /tmp/tauri-bundler.crate /tmp/tauri-bundler-${TAURI_BUNDLER_VERSION} \
    && dnf -y --disablerepo='*' --enablerepo='vault-*' install java-17-openjdk-headless \
    && dnf clean all \
    && mkdir -p /opt/jsign \
    && curl -fsSL -o /opt/jsign/jsign.jar \
        https://github.com/ebourg/jsign/releases/download/${JSIGN_VERSION}/jsign-${JSIGN_VERSION}.jar \
    && printf '%s  %s\n' "${JSIGN_SHA256}" /opt/jsign/jsign.jar | sha256sum -c - \
    && printf '#!/bin/sh\nexec java -jar /opt/jsign/jsign.jar "$@"\n' > /usr/local/bin/jsign \
    && chmod a+rx /usr/local/bin/jsign && chmod -R a+rX /opt/jsign /opt/tauri-nsis \
    && java -version

WORKDIR /src
