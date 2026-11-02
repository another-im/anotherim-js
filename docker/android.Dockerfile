# This client's Android build image: everything `make docker-android` needs
# to turn a clone of this repository into the apk, with nothing else on
# disk -- the backend nested at libtacky/ cross-built for bionic
# (libtacky/platforms/android.mk, libtacky-android.a), its libwebrtc media
# backend for arm64 (libtacky/platforms/webrtc.mk's `android`,
# libtackymedia_webrtc-android.so and webrtc-android.jar), and the Tauri shell
# packaged by gradle (`cargo tauri android build`). Driven by docker/run.sh,
# which builds it as anotherim-js-build:android.
#
# Derived from this client's own web image (docker/web.Dockerfile, which
# run.sh builds first and passes in as BASE): that one already has the
# backend's toolchain (Tcl 9 for the host tclsh the cross passes run, cmake,
# ninja), node for the UI, the Rust 1.99.1 that builds everything native and
# the Tauri CLI at the pinned version. What only Android needs is added
# here, the same set the workspace's docker/android.Dockerfile and
# docker/tauri-android.Dockerfile carried: a JDK for gradle, the NDK r29 the
# archive and the wrapper are built against, the SDK with the platforms and
# build-tools the gradle project names, and Rust's Android targets.
ARG BASE=anotherim-js-build:web
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# JDK 21: gradle's jlink step fails on newer JDKs, and 21 is what the Android
# Gradle plugin the project names (and sdkmanager) run on.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openjdk-21-jdk-headless \
    && rm -rf /var/lib/apt/lists/*
ENV JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64

# NDK r29. It has to be r29: libtacky-android.a is built against it, r27's
# libc++ has no __cxa_init_primary_exception, and API levels below 30 stub no
# pthread_cond_clockwait -- an older kit links with undefined symbols a long
# way from their cause. Its toolchain bin/ stays off PATH (it carries ld,
# clang and llvm binutils that would shadow the native ones): the backend's
# android.mk names every compiler by absolute path and puts the directory on
# PATH for the one recursive make that wants the bare names.
ARG NDK_VERSION=r29
ARG NDK_SHA256=4abbbcdc842f3d4879206e9695d52709603e52dd68d3c1fff04b3b5e7a308ecf
ENV ANDROID_NDK=/opt/android-ndk-${NDK_VERSION}
RUN curl -fsSL --retry 5 -o /tmp/ndk.zip \
        https://dl.google.com/android/repository/android-ndk-${NDK_VERSION}-linux.zip \
    && printf '%s  %s\n' "${NDK_SHA256}" /tmp/ndk.zip | sha256sum -c - \
    && unzip -q /tmp/ndk.zip -d /opt \
    && rm -f /tmp/ndk.zip

# The SDK, from the command-line tools bundle (checksum-pinned; what
# sdkmanager fetches publishes no checksum and cannot be pinned, which is why
# this layer comes after the NDK). The versions are the gradle project's:
# compileSdk 36 and build-tools 36.0.0 for the app module
# (src-tauri/gen/android/app/build.gradle.kts), build-tools 35.0.0 for
# Tauri's own Android library module, which keeps the plugin's default and
# lives in the tauri crate (read-only). Installed here because gradle cannot
# write the image's SDK: the container runs as the invoking user.
ARG CMDLINE_TOOLS=13114758
ARG CMDLINE_TOOLS_SHA256=7ec965280a073311c339e571cd5de778b9975026cfcbe79f2b1cdcb1e15317ee
ENV ANDROID_HOME=/opt/android-sdk
ENV ANDROID_SDK_ROOT=${ANDROID_HOME}
RUN curl -fsSL --retry 5 -o /tmp/tools.zip \
        https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS}_latest.zip \
    && printf '%s  %s\n' "${CMDLINE_TOOLS_SHA256}" /tmp/tools.zip | sha256sum -c - \
    && mkdir -p ${ANDROID_HOME}/cmdline-tools \
    && unzip -q /tmp/tools.zip -d ${ANDROID_HOME}/cmdline-tools \
    && mv ${ANDROID_HOME}/cmdline-tools/cmdline-tools ${ANDROID_HOME}/cmdline-tools/latest \
    && rm -f /tmp/tools.zip \
    && yes | ${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null \
    && ${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager \
        "platform-tools" \
        "build-tools;36.0.0" \
        "build-tools;35.0.0" \
        "platforms;android-35" \
        "platforms;android-36" >/dev/null \
    && rm -rf /root/.android \
    && chmod -R a+rX ${ANDROID_HOME}

# NDK_HOME is the name cargo-mobile2 (behind `cargo tauri android`) reads.
# `cargo tauri android init --ci` does not read it: it lists
# $ANDROID_HOME/ndk/* and takes the newest, so the NDK is linked in there
# under the name sdkmanager would have given it.
ENV NDK_HOME=${ANDROID_NDK}
RUN mkdir -p ${ANDROID_HOME}/ndk \
    && ln -s ${ANDROID_NDK} ${ANDROID_HOME}/ndk/$(sed -n 's/^Pkg.Revision = //p' ${ANDROID_NDK}/source.properties)

# Rust's Android standard libraries for the native toolchain (1.99.1, the one
# on PATH): aarch64 builds the backend's tacky-core staticlib (android.mk)
# and the shell's library; the other three are there because cargo-mobile2
# installs whatever of them is missing through rustup at run time, into this
# read-only toolchain directory or not at all.
RUN CARGO_HOME=/opt/cargo rustup target add \
        aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android \
    && chmod -R a+rX /opt/rustup /opt/cargo

ENV PATH=${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools:$PATH
WORKDIR /src
