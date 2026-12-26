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
  # NAME := value, as a makefile of libtacky's states a pin: its last
  # assignment at the start of a line (a value ends at a space, a tab, a
  # comment or the line's end).
  pin =
    text: name:
    let
      m = builtins.match "(.*\n)?${name}[ \t]*[:?]?=[ \t]*([^ \t\n#]+)[^\n]*\n.*" text;
    in
    if m == null then throw "libtacky: its makefiles define no ${name}" else builtins.elemAt m 1;

  tclMk = read "tcl.mk";
  depsMk = read "deps.mk";

  version = builtins.head (
    builtins.match ".*namespace eval ::tacky [{] variable LibraryVersion ([^ }]+) [}].*" (
      read (
        lib.findFirst (path: builtins.pathExists (src + "/${path}"))
          (throw "libtacky: no disco.tcl, which holds LibraryVersion")
          [
            "tacky/xmpp/discovery/disco.tcl"
            "tacky/xmpp/modules/disco.tcl" # before 1.5-rc3
          ]
      )
    )
  );

  # A pin's value with the $(NAME)s in it expanded from the same makefile.
  expand =
    text: value:
    lib.concatMapStrings (
      x: if builtins.isList x then expand text (pin text (builtins.head x)) else x
    ) (builtins.split "\\$[(]([A-Z0-9_]+)[)]" value);
  var = text: name: expand text (pin text name);
  # The LibreSSL URL is written into its fetch rule, not a variable.
  libresslUrl =
    let
      m = builtins.match ".*call fetch,(https://[^,]*libressl-)[$][(]LIBRESSL_VER[)](\\.tar\\.gz),.*" depsMk;
    in
    if m == null then
      throw "libtacky: no LibreSSL fetch rule in deps.mk"
    else
      "${builtins.elemAt m 0}${var depsMk "LIBRESSL_VER"}${builtins.elemAt m 1}";

  # Where each tarball goes: the build trees the Makefile looks in, under
  # _build. A download libtacky adds to `make lib` fails the offline build
  # by name (TCL_OFFLINE) until it is listed here.
  tarballs = {
    "_build/deps/${var tclMk "TCL_TAR"}" = fetchurl {
      url = var tclMk "TCL_URL";
      sha256 = pin tclMk "TCL_SHA256";
    };
    "_build/deps/${var tclMk "TCLLIB_TAR"}" = fetchurl {
      url = var tclMk "TCLLIB_URL";
      sha256 = pin tclMk "TCLLIB_SHA256";
    };
    "_build/libressl/libressl-${var depsMk "LIBRESSL_VER"}.tar.gz" = fetchurl {
      url = libresslUrl;
      sha256 = pin depsMk "LIBRESSL_SHA256";
    };
    "_build/sqlcipher/sqlcipher-${var depsMk "SQLCIPHER_VER"}.tar.gz" = fetchurl {
      name = "sqlcipher-${var depsMk "SQLCIPHER_VER"}.tar.gz";
      url = var depsMk "SQLCIPHER_URL";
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

  passthru = { inherit webrtc cargoVendor tarballs; };

  meta = {
    description = "The Tacky XMPP client library";
    homepage = "https://dev.another.im/another-im/libtacky";
    license = lib.licenses.gpl3Only;
    platforms = lib.platforms.linux;
  };
}
