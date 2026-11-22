# libtackymedia_webrtc.so, the media library libtacky's binding loads by path,
# built as libtacky's tacky-media/webrtc.mk builds it (src is libtacky's
# tacky-media/, the parts of it this build reads): tacky-media/webrtc/
# over the pinned prebuilt libwebrtc, compiled by the Chromium clang and
# against the libc++ sources that archive was built with. Every pin is read
# from the libtacky/ submodule: the release and checksums from webrtc.mk, the
# libc++ commits from the prebuilt's own VERSIONS file.
{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  cmake,
  ninja,
  zlib,
  glibc,
  alsa-lib,
  dbus,
  libpulseaudio,
  pipewire,
  src,
}:

let
  webrtcMk = builtins.readFile (src + "/webrtc.mk");
  pin =
    name:
    let
      m = builtins.match "(.*\n)?${name} *[:?]?= *([^ \n]+)\n.*" webrtcMk;
    in
    if m == null then
      throw "libtacky: tacky-media/webrtc.mk defines no ${name}"
    else
      builtins.elemAt m 1;
  # The Linux host's clang checksum, which follows the Mac one in the file.
  clangSha = builtins.elemAt (builtins.match ".*WEBRTC_CLANG_HOST *[?]?= *Linux_x64\nWEBRTC_CLANG_SHA256 *[?]?= *([0-9a-f]+)\n.*" webrtcMk) 0;

  release = pin "WEBRTC_RELEASE";
  asset = pin "WEBRTC_LINUX_ASSET";

  prebuilt = stdenv.mkDerivation {
    pname = "libwebrtc-prebuilt";
    version = release;
    src = fetchurl {
      url = "https://github.com/shiguredo-webrtc-build/webrtc-build/releases/download/${release}/${asset}";
      sha256 = pin "WEBRTC_LINUX_SHA256";
    };
    dontConfigure = true;
    dontBuild = true;
    dontFixup = true;
    installPhase = "cp -r . $out";
  };

  clangPkg = pin "WEBRTC_CLANG_PKG";
  clang = stdenv.mkDerivation {
    pname = "chromium-clang";
    version = lib.removeSuffix ".tar.xz" clangPkg;
    src = fetchurl {
      url = "https://commondatastorage.googleapis.com/chromium-browser-clang/Linux_x64/${clangPkg}";
      sha256 = clangSha;
    };
    sourceRoot = ".";
    nativeBuildInputs = [ autoPatchelfHook ];
    buildInputs = [
      zlib
      stdenv.cc.cc.lib
    ];
    dontConfigure = true;
    dontBuild = true;
    dontStrip = true;
    # Its runtimes for other targets (Android, Fuchsia, ...) link those
    # systems' libraries; what this build runs is checked below instead.
    autoPatchelfIgnoreMissingDeps = true;
    installPhase = "mkdir $out && cp -r bin lib $out/";
    doInstallCheck = true;
    installCheckPhase = ''
      $out/bin/clang++ --version
      $out/bin/ld.lld --version
    '';
  };

  # The libc++ trees, at the commits the prebuilt names (VERSIONS).
  versions = builtins.readFile "${prebuilt}/VERSIONS";
  ver = key: builtins.elemAt (builtins.match "(.*\n)?${key}=([^\n]+)\n.*" versions) 1;
  git =
    key:
    builtins.fetchGit {
      url = ver "WEBRTC_SRC_${key}_URL";
      rev = ver "WEBRTC_SRC_${key}_COMMIT";
      shallow = true;
    };
  libcxx = git "THIRD_PARTY_LIBCXX_SRC";
  libcxxabi = git "THIRD_PARTY_LIBCXXABI_SRC";
  buildtools = git "BUILDTOOLS";

  gccDir = "${stdenv.cc.cc}/lib/gcc/${stdenv.hostPlatform.config}/${stdenv.cc.cc.version}";
  # The pinned clang knows no Nix: where glibc and gcc's runtime are.
  toolchainFlags = "--gcc-install-dir=${gccDir} -idirafter ${lib.getDev glibc}/include -B${lib.getLib glibc}/lib -L${lib.getLib glibc}/lib -L${stdenv.cc.cc.lib}/lib";
in
stdenv.mkDerivation {
  pname = "libtackymedia-webrtc";
  version = release;
  inherit src;
  setSourceRoot = "sourceRoot=$(echo */webrtc)";

  nativeBuildInputs = [
    cmake
    ninja
  ];

  postUnpack = ''
    chmod -R u+w .
  '';

  preConfigure = ''
    mkdir -p third_party
    ln -sfn ${clang} third_party/clang
    ln -sfn ${libcxx} third_party/libcxx
    ln -sfn ${libcxxabi} third_party/libcxxabi
    ln -sfn ${buildtools}/third_party/libc++ third_party/buildtools-libcxx
    ln -sfn ${prebuilt} third_party/webrtc
  '';

  # webrtc/'s flags are complete and Chromium's: no build type of CMake's.
  cmakeBuildType = "None";
  # The pinned clang, not stdenv's compiler, which nixpkgs' CMake hook would name.
  cmakeFlags = [
    "-DCMAKE_C_COMPILER=${clang}/bin/clang"
    "-DCMAKE_CXX_COMPILER=${clang}/bin/clang++"
  ];
  # CMake takes these as its initial C, C++ and linker flags.
  env = {
    CFLAGS = toolchainFlags;
    CXXFLAGS = toolchainFlags;
    LDFLAGS = toolchainFlags;
  };

  # What it opens by name at run time: audio, the session bus and the screen cast.
  postFixup = ''
    patchelf --add-rpath ${
      lib.makeLibraryPath [
        alsa-lib
        dbus
        libpulseaudio
        pipewire
        stdenv.cc.cc.lib
      ]
    } $out/lib/libtackymedia_webrtc.so
  '';

  installPhase = ''
    runHook preInstall
    install -Dm755 libtackymedia_webrtc.so $out/lib/libtackymedia_webrtc.so
    runHook postInstall
  '';

  dontStrip = true;

  meta = {
    description = "libtacky's media library over libwebrtc";
    homepage = "https://dev.another.im/another-im/libtacky";
    license = lib.licenses.gpl3Plus;
    platforms = [ "x86_64-linux" ];
  };
}
