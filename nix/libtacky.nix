# libtacky, built from the libtacky/ submodule at the commit this tree pins:
# its own `make install` (libtacky's docs/building.md, "Packaging"), offline.
# Every download that build would make is fetched here first, from the pins
# libtacky itself carries -- the checksums in its makefiles and the Cargo.lock
# of each crate -- so nothing in this file follows a libtacky release.
{
  lib,
  stdenv,
  fetchurl,
  rustPlatform,
  symlinkJoin,
  cargo,
  rustc,
  python3,
  pkg-config,
  cmake,
  ninja,
  perl,
  which,
  file,
  zip,
  unzip,
  zlib,
  webrtc,
  src,
}:

let
  read = path: builtins.readFile (src + "/${path}");
  # NAME := value, as a makefile of libtacky's states a pin.
  pin =
    text: name:
    let
      m = builtins.match "(.*\n)?${name} *[:?]?= *([^ \n]+)\n.*" text;
    in
    if m == null then throw "libtacky: its makefiles define no ${name}" else builtins.elemAt m 1;

  tclMk = read "tcl.mk";
  depsMk = read "deps.mk";

  version = builtins.head (
    builtins.match ".*namespace eval ::tacky [{] variable LibraryVersion ([^ }]+) [}].*" (
      read "tacky/xmpp/modules/disco.tcl"
    )
  );

  tclVer = pin tclMk "TCL_VER";
  tcllibVer = pin tclMk "TCLLIB_VER";
  libresslVer = pin depsMk "LIBRESSL_VER";
  sqlcipherVer = pin depsMk "SQLCIPHER_VER";

  tarballs = {
    "_build/deps/tcl${tclVer}-src.tar.gz" = fetchurl {
      url = "https://prdownloads.sourceforge.net/tcl/tcl${tclVer}-src.tar.gz";
      sha256 = pin tclMk "TCL_SHA256";
    };
    "_build/deps/tcllib-${tcllibVer}.tar.gz" = fetchurl {
      url = "https://core.tcl-lang.org/tcllib/uv/tcllib-${tcllibVer}.tar.gz";
      sha256 = pin tclMk "TCLLIB_SHA256";
    };
    "_build/libressl/libressl-${libresslVer}.tar.gz" = fetchurl {
      url = "https://cdn.openbsd.org/pub/OpenBSD/LibreSSL/libressl-${libresslVer}.tar.gz";
      sha256 = pin depsMk "LIBRESSL_SHA256";
    };
    "_build/sqlcipher/sqlcipher-${sqlcipherVer}.tar.gz" = fetchurl {
      name = "sqlcipher-${sqlcipherVer}.tar.gz";
      url = "https://github.com/sqlcipher/sqlcipher/archive/refs/tags/v${sqlcipherVer}.tar.gz";
      sha256 = pin depsMk "SQLCIPHER_SHA256";
    };
  };

  # One vendor directory for every crate libtacky builds, each from its own lockfile.
  crates = builtins.filter (n: builtins.pathExists (src + "/${n}/Cargo.lock")) (
    builtins.attrNames (
      lib.filterAttrs (n: t: t == "directory" && lib.hasPrefix "tacky-" n) (builtins.readDir src)
    )
  );
  cargoVendor = symlinkJoin {
    name = "libtacky-${version}-cargo-vendor";
    paths = map (c: rustPlatform.importCargoLock { lockFile = src + "/${c}/Cargo.lock"; }) crates;
  };
in
stdenv.mkDerivation {
  pname = "libtacky";
  inherit version src;

  nativeBuildInputs = [
    cargo
    rustc
    python3
    pkg-config
    cmake
    ninja
    perl
    which
    file
    zip
    unzip
  ];
  buildInputs = [ zlib ];

  dontConfigure = true;
  dontUseCmakeConfigure = true;
  # The archive is linked as it was built, and the media library's copy keeps
  # the run path ./webrtc.nix gave it.
  dontStrip = true;
  dontPatchELF = true;
  enableParallelBuilding = true;

  postPatch = ''
    patchShebangs tools
    ${lib.concatStrings (
      lib.mapAttrsToList (dest: tarball: ''
        mkdir -p ${dirOf dest}
        cp ${tarball} ${dest}
      '') tarballs
    )}
    export CARGO_HOME=$PWD/_build/cargo
    mkdir -p $CARGO_HOME
    cat > $CARGO_HOME/config.toml <<EOF
    [source.crates-io]
    replace-with = "vendored-sources"
    [source.vendored-sources]
    directory = "${cargoVendor}"
    EOF
  '';

  # The webrtc backend: the call binding goes into the archive, and the media
  # library it opens by path is ./webrtc.nix's, installed beside it.
  makeFlags = [
    "HOST=1"
    "OFFLINE=1"
    "WASM=0"
    "MEDIA_BACKEND=webrtc"
    "WEBRTC_SO=${webrtc}/lib/libtackymedia_webrtc.so"
  ];

  # release-build's archive, without its webrtc-lib step (built apart) or
  # the tackyd-json daemon (not installed).
  buildPhase = ''
    runHook preBuild
    mkdir -p _build/release
    make $makeFlags JOBS=$NIX_BUILD_CORES CARGO_PROFILE=release LIBOUT=$PWD/_build/release/libtacky.a lib
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    make $makeFlags -o release-build PREFIX=$out install
    runHook postInstall
  '';

  passthru = { inherit webrtc cargoVendor; };

  meta = {
    description = "The Tacky XMPP client library";
    homepage = "https://dev.another.im/another-im/libtacky";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.linux;
  };
}
