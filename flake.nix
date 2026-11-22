{
  description = "another.im, an XMPP chat client: the Tauri desktop shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  # The backend is the libtacky/ submodule, built from the commit this tree pins.
  inputs.self.submodules = true;

  outputs =
    { self, nixpkgs }:
    let
      # libtacky's release package, which the build links (nix/libtacky.nix),
      # is x86_64 Linux only.
      system = "x86_64-linux";
      packagesFor = pkgs: rec {
        webrtc = pkgs.callPackage ./nix/webrtc.nix { src = ./libtacky; };
        libtacky = pkgs.callPackage ./nix/libtacky.nix {
          src = ./libtacky;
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
