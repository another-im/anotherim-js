# libtacky's release package, the one LIBTACKY_VERSION names
# (docs/packaging.md): the static archive the shell links and the webrtc
# media library it loads. Prebuilt, so nothing of the libtacky/ submodule is
# needed and a flake input of this repository builds without it.
{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  zstd,
  alsa-lib,
  dbus,
  libpulseaudio,
  pipewire,
}:

let
  version = builtins.head (
    builtins.match ".*\nLIBTACKY_VERSION = ([^\n]+)\n.*" (builtins.readFile ../LIBTACKY_VERSION)
  );
in
stdenv.mkDerivation {
  pname = "libtacky";
  inherit version;

  src = fetchurl {
    url = "https://dev.another.im/another-im/libtacky/releases/download/v${version}/libtacky-${version}-linux-x86_64.tar.zst";
    # The package's line in that release's SHA256SUMS; changes with LIBTACKY_VERSION.
    sha256 = "2aa0fb8b0eb8cf7d52e88728eff4beef6b2515a427803e4c4e84195a98b65df8";
  };

  nativeBuildInputs = [
    autoPatchelfHook
    zstd
  ];
  buildInputs = [ stdenv.cc.cc.lib ];
  # What libwebrtc opens by name at run time: audio, and the screen cast.
  appendRunpaths = lib.makeLibraryPath [
    alsa-lib
    dbus
    libpulseaudio
    pipewire
  ];

  dontConfigure = true;
  dontBuild = true;
  # The archive is linked as it was built.
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r include lib share $out/
    runHook postInstall
  '';

  meta = {
    description = "The Tacky XMPP client library (prebuilt release package)";
    homepage = "https://dev.another.im/another-im/libtacky";
    license = lib.licenses.gpl3Plus;
    platforms = [ "x86_64-linux" ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
