# The desktop shell, as docs/packaging.md builds it: the UI with npm, the
# shell with cargo, against a libtacky built apart (LIBTACKY_PREBUILT).
# Both dependency sets come from the lockfiles, so no hash here follows them.
{
  lib,
  rustPlatform,
  importNpmLock,
  nodejs,
  pkg-config,
  removeReferencesTo,
  wrapGAppsHook3,
  glib-networking,
  gst_all_1,
  gtk3,
  libayatana-appindicator,
  libsoup_3,
  webkitgtk_4_1,
  libtacky,
  rev ? "unknown",
  lastModifiedDate ? "",
}:

let
  d = lastModifiedDate;
  part = builtins.substring;
in
rustPlatform.buildRustPackage {
  pname = "anotherim";
  version = (lib.importJSON ../src-tauri/tauri.conf.json).version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../LIBTACKY_VERSION
      ../LICENSE
      ../CHANGELOG.md
      ../flatpak
      ../src-tauri
      ../tools
      ../ui
    ];
  };

  cargoRoot = "src-tauri";
  buildAndTestSubdir = "src-tauri";
  cargoLock.lockFile = ../src-tauri/Cargo.lock;
  buildFeatures = [ "desktop" ];

  npmRoot = "ui";
  npmDeps = importNpmLock { npmRoot = ../ui; };

  nativeBuildInputs = [
    removeReferencesTo
    nodejs
    importNpmLock.npmConfigHook
    pkg-config
    wrapGAppsHook3
  ];

  buildInputs = [
    glib-networking
    gtk3
    libsoup_3
    webkitgtk_4_1
    # What the webview plays voice messages and video with.
    gst_all_1.gstreamer
    gst_all_1.gst-plugins-base
    gst_all_1.gst-plugins-good
    gst_all_1.gst-plugins-bad
  ];

  env = {
    LIBTACKY_PREBUILT = "${libtacky}";
    # The About page's lines: no git in the sandbox (ui/vite.config.ts, buildInfo).
    ANOTHER_IM_COMMIT = rev;
    ANOTHER_IM_BUILD_DATE = lib.optionalString (
      d != ""
    ) "${part 0 4 d}-${part 4 2 d}-${part 6 2 d} ${part 8 2 d}:${part 10 2 d}Z";
  };

  preBuild = ''
    # The package's commit when it names one (a release package does; a build
    # from the submodule has no git to ask).
    commit=$(sed -n 's/.*"commit": "\([0-9a-f]\{8\}\).*/\1/p' ${libtacky}/share/libtacky/manifest.json)
    export ANOTHER_IM_TACKY_VERSION="${libtacky.version}''${commit:+ ($commit)}"
    (cd ui && npm run build)
  '';

  # The shell's tests are run by make test-shell, not here.
  doCheck = false;

  postInstall = ''
    # The crate's library output, which the desktop binary does not load.
    rm -r $out/lib
    for size in 32x32 128x128 256x256; do
      install -Dm644 src-tauri/icons/$size.png $out/share/icons/hicolor/$size/apps/im.another.messenger.png
    done
    install -Dm644 flatpak/im.another.messenger.desktop -t $out/share/applications
    install -Dm644 flatpak/im.another.messenger.metainfo.xml -t $out/share/metainfo
    install -Dm644 src-tauri/dbus/im.another.messenger.service -t $out/share/dbus-1/services
    substituteInPlace $out/share/dbus-1/services/im.another.messenger.service \
      --replace-fail /usr/bin/anotherim $out/bin/anotherim
  '';

  # Wrapped by hand, so the media library below is not taken for a program.
  dontWrapGApps = true;
  postFixup = ''
    wrapGApp $out/bin/anotherim
    # The media library beside the executable, where the shell looks first;
    # the libtacky prefix build.rs baked in is then no run-time dependency,
    # nor are the paths of libtacky's crates its panic messages name.
    ln -s ${libtacky.webrtc}/lib/libtackymedia_webrtc.so $out/bin/libtackymedia_webrtc.so
    remove-references-to -t ${libtacky} -t ${libtacky.cargoVendor} $out/bin/.anotherim-wrapped
  '';

  # tray-icon opens libayatana-appindicator3 by name.
  preFixup = ''
    gappsWrapperArgs+=(--prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ libayatana-appindicator ]})
  '';

  meta = {
    description = "An XMPP chat client";
    homepage = "https://another.im";
    license = lib.licenses.mpl20;
    mainProgram = "anotherim";
    platforms = [ "x86_64-linux" ];
  };
}
