# The Android device lane's image (docker/android-emulator.sh, `make
# test-android-device`): the android image (docker/android.Dockerfile, the
# SDK, the JDK, adb) plus the emulator and one system image, so the free apk
# can be installed and driven on a headless Android with nothing on the
# host but /dev/kvm. Built by docker/run.sh as anotherim-js-build:emulator,
# FROM anotherim-js-build:android.
#
# API 35, x86_64, with Google APIs: x86_64 because the emulator runs only a
# guest of the host's architecture at native speed (an arm64 guest on
# x86_64 is TCG, far too slow to boot), and Google APIs because only those
# images carry the native bridge (ARM translation) that runs an arm64 apk on
# an x86_64 guest: the AOSP "default" image lists x86_64 alone
# (ro.product.cpu.abilist, measured 2026-11-02), and the apk is arm64-only
# (libtacky-android.a and the prebuilt libwebrtc are aarch64), so the lane
# runs the very libraries a phone runs, translated. The image's Play
# services stay unused: the lane installs the free flavour, which has no
# Google code and registers with the lane's own fake distributor. The lane
# checks the ABI list before it installs and says so when arm64-v8a is not
# in it.
# What sdkmanager fetches publishes no checksum and cannot be pinned (as in
# the android image); the package revisions it took are written to
# /opt/android-sdk/emulator-packages.txt and printed by every run.
ARG BASE=anotherim-js-build:android
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# The emulator's own shared libraries for a run without a window (-no-window
# still links Qt's and X's client libraries, PulseAudio's and NSS), and
# python3 is already there for the lane's dump parsing.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libpulse0 libnss3 libxcomposite1 libxcursor1 libxi6 libxtst6 libxrandr2 \
        libxdamage1 libxkbfile1 libasound2t64 libgl1 libegl1 libdrm2 libgbm1 \
        libxkbcommon0 libxkbcommon-x11-0 libxcb-cursor0 libbsd0 iproute2 \
    && rm -rf /var/lib/apt/lists/*

ARG SYSTEM_IMAGE="system-images;android-35;google_apis;x86_64"
ENV ANOTHER_IM_EMULATOR_IMAGE=${SYSTEM_IMAGE}
RUN yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "emulator" "${SYSTEM_IMAGE}" >/dev/null \
    && sdkmanager --list_installed 2>/dev/null | grep -E 'emulator|system-images|platform-tools' > ${ANDROID_HOME}/emulator-packages.txt \
    && rm -rf /root/.android \
    && chmod -R a+rX ${ANDROID_HOME}

ENV PATH=${ANDROID_HOME}/emulator:$PATH
WORKDIR /src
