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
  makeShellWrapper,
  wrapGAppsHook3,
  glib,
  glib-networking,
  xdg-utils,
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
  # The variables the opener gives back to a program it starts as the
  # session had them (src-tauri/src/opener.rs, APPRUN_VARS, which the
  # AppImage's first AppRun hook saves the same way).
  apprunVars =
    let
      m = builtins.match ".*pub const APPRUN_VARS: &[[]&str[]] = &[[]([^;]*)[]];.*" (
        builtins.readFile ../src-tauri/src/opener.rs
      );
    in
    if m == null then
      throw "anotherim: no APPRUN_VARS in src-tauri/src/opener.rs"
    else
      builtins.filter builtins.isString (
        builtins.concatLists (
          builtins.filter builtins.isList (builtins.split "\"([A-Z0-9_]+)\"" (builtins.head m))
        )
      );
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
    makeShellWrapper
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
    # What the webview plays and records voice messages and video with;
    # gst-libav for a phone's H.264 and AAC (docker/appimage.sh checks the
    # same for the AppImage).
    gst_all_1.gstreamer
    gst_all_1.gst-plugins-base
    gst_all_1.gst-plugins-good
    gst_all_1.gst-plugins-bad
    gst_all_1.gst-libav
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
    rm -rf $out/lib
    for size in 32x32 128x128 256x256; do
      install -Dm644 src-tauri/icons/$size.png $out/share/icons/hicolor/$size/apps/im.another.messenger.png
    done
    install -Dm644 flatpak/im.another.messenger.desktop -t $out/share/applications
    install -Dm644 flatpak/im.another.messenger.metainfo.xml -t $out/share/metainfo
    install -Dm644 src-tauri/dbus/im.another.messenger.service -t $out/share/dbus-1/services
    substituteInPlace $out/share/dbus-1/services/im.another.messenger.service \
      --replace-fail /usr/bin/anotherim $out/bin/anotherim
  '';

  # The binary and the media library it looks for beside itself go to
  # libexec, and only the wrapper to bin, so the library is on no PATH. The
  # libtacky prefix build.rs baked in is then no run-time dependency, nor are
  # the paths of libtacky's crates its panic messages name.
  dontWrapGApps = true;
  preFixup = ''
    mkdir -p $out/libexec/anotherim
    mv $out/bin/anotherim $out/libexec/anotherim/anotherim
    ln -s ${libtacky.webrtc}/lib/libtackymedia_webrtc.so $out/libexec/anotherim/libtackymedia_webrtc.so
    # First the session's values of what the wrapper changes, for the
    # programs the app starts (opener.rs puts them back: a browser or a
    # viewer must not load this package's GIO and GStreamer modules). Then
    # tray-icon's libayatana-appindicator3, opened by name; xdg-open for
    # links and files and gsettings for the clock format. ANOTHERIM_LAUNCHER
    # is what the autostart entry starts (autostart_entry.rs): this wrapper
    # as PATH has it (the profile's, which an update keeps), else this
    # wrapper itself, never the bare binary.
    makeShellWrapper $out/libexec/anotherim/anotherim $out/bin/anotherim \
      --run ${lib.escapeShellArg ''
        ANOTHERIM_APPRUN_UNSET=
        for v in ${lib.concatStringsSep " " apprunVars}; do
          if [ -n "''${!v+x}" ]; then export "ANOTHERIM_APPRUN_SAVED_$v=''${!v}"
          else ANOTHERIM_APPRUN_UNSET="$ANOTHERIM_APPRUN_UNSET $v"; fi
        done
        export ANOTHERIM_APPRUN_UNSET''} \
      "''${gappsWrapperArgs[@]}" \
      --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ libayatana-appindicator ]} \
      --suffix PATH : ${
        lib.makeBinPath [
          xdg-utils
          glib.bin
        ]
      } \
      --set ANOTHERIM_LAUNCHER "anotherim:$out/bin/anotherim"
  '';
  postFixup = ''
    remove-references-to -t ${libtacky} -t ${libtacky.cargoVendor} $out/libexec/anotherim/anotherim
  '';

  meta = {
    description = "An XMPP chat client";
    homepage = "https://another.im";
    # The app's own, and libtacky's, which is linked in.
    license = with lib.licenses; [
      mpl20
      gpl3Only
    ];
    mainProgram = "anotherim";
    platforms = [ "x86_64-linux" ];
  };
}
