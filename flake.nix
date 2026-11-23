{
  description = "another.im, an XMPP chat client: the Tauri desktop shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  # The backend is the libtacky/ submodule, built from the commit this tree pins.
  inputs.self.submodules = true;

  outputs =
    { self, nixpkgs }:
    let
      # libwebrtc's prebuilt and Chromium's clang (nix/webrtc.nix) are
      # x86_64 Linux only.
      system = "x86_64-linux";
      # Without the submodule ./libtacky is empty: Lix, Nix before 2.27, or a
      # tarball fetch of this repository.
      libtackySrc =
        if builtins.pathExists ./libtacky/tcl.mk then
          ./libtacky
        else
          throw "anotherim: libtacky/ is empty; this flake needs its submodule (Nix 2.27 or later, fetched as git)";
      packagesFor = pkgs: rec {
        # What libtackymedia_webrtc.so is built from, so that only a change
        # there rebuilds it.
        webrtc = pkgs.callPackage ./nix/webrtc.nix {
          src = nixpkgs.lib.fileset.toSource {
            root = libtackySrc + "/tacky-media";
            fileset = nixpkgs.lib.fileset.unions (
              map (p: libtackySrc + "/tacky-media/${p}") [
                "webrtc.mk"
                "include"
                "src"
                "webrtc"
              ]
            );
          };
        };
        libtacky = pkgs.callPackage ./nix/libtacky.nix {
          src = libtackySrc;
          inherit webrtc;
        };
        anotherim = pkgs.callPackage ./nix/package.nix {
          inherit libtacky;
          rev = self.shortRev or self.dirtyShortRev or "unknown";
          lastModifiedDate = self.lastModifiedDate or "";
        };
      };
    in
    {
      packages.${system} = packagesFor nixpkgs.legacyPackages.${system} // {
        default = self.packages.${system}.anotherim;
      };

      # pkgs.anotherim, built with the nixpkgs of the system that applies it.
      overlays.default = final: _prev: { inherit (packagesFor final) anotherim; };

      apps.${system}.default = {
        type = "app";
        program = "${self.packages.${system}.anotherim}/bin/anotherim";
        meta.description = "another.im, the desktop app";
      };
    };
}
