{
  description = "P7 Commands GNOME Shell extension";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    nixpkgs-45.url = "github:NixOS/nixpkgs/nixos-23.11";
    nixpkgs-46.url = "github:NixOS/nixpkgs/nixos-24.05";
    nixpkgs-47.url = "github:NixOS/nixpkgs/nixos-24.11";
    nixpkgs-48.url = "github:NixOS/nixpkgs/nixos-25.05";
    nixpkgs-49.url = "github:NixOS/nixpkgs/nixos-25.11";
    nixpkgs-50.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = inputs @ {
    self,
    nixpkgs,
    ...
  }: let
    systems = ["x86_64-linux" "aarch64-linux"];
    forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f system);
    pkgsFor = system: import nixpkgs {inherit system;};
    buildPackagesFor = pkgs:
      with pkgs; [
        glib
        gnome-shell
        unzip
        zip
      ];
    formatterPkgsFor = pkgs:
      with pkgs; [
        treefmt
        alejandra
        biome
        deno
      ];
    metadata = builtins.fromJSON (builtins.readFile ./metadata.json);
    uuid = metadata.uuid;
    versionNixpkgs = {
      "gnome-45" = inputs.nixpkgs-45;
      "gnome-46" = inputs.nixpkgs-46;
      "gnome-47" = inputs.nixpkgs-47;
      "gnome-48" = inputs.nixpkgs-48;
      "gnome-49" = inputs.nixpkgs-49;
      "gnome-50" = inputs.nixpkgs-50;
    };
  in {
    packages = forAllSystems (system: let
      pkgs = pkgsFor system;
      buildPackages = buildPackagesFor pkgs;
      inherit (pkgs.lib.fileset) fileFilter toSource unions;
      # Make pack/install inputs; generated schemas and ZIPs stay out.
      packageSrc = toSource {
        root = ./.;
        fileset = unions ([
            ./Makefile
            ./metadata.json
            ./extension.js
            ./prefs.js
            ./README.md
            ./CHANGELOG.md
            (fileFilter (file: file.hasExt "gschema.xml") ./schemas)
          ]
          ++ map (fileFilter (file: file.hasExt "js")) [./common ./cmds ./shell ./prefs]);
      };
    in rec {
      p7-cmds = pkgs.stdenvNoCC.mkDerivation {
        pname = "gnome-shell-extension-p7-cmds";
        extensionUuid = uuid;

        version = builtins.toString metadata.version;
        src = packageSrc;
        nativeBuildInputs = buildPackages;

        buildPhase = ''
          runHook preBuild
          make pack
          runHook postBuild
        '';

        installPhase = ''
          runHook preInstall
          make install DESTDIR=$out
          runHook postInstall
        '';
      };

      default = p7-cmds;
    });

    formatter = forAllSystems (system: let
      pkgs = pkgsFor system;
      formatterPkgs = formatterPkgsFor pkgs;
    in
      pkgs.writeShellApplication {
        name = "treefmt";
        runtimeInputs = formatterPkgs;
        text = "treefmt";
      });

    devShells = forAllSystems (system: let
      worktree = import ./nix/worktree {inherit pkgs;};
      pkgs = pkgsFor system;
      buildPackages = buildPackagesFor pkgs;
      formatterPkgs = formatterPkgsFor pkgs;
      versionShells =
        nixpkgs.lib.mapAttrs (
          _name: source: let
            versionPkgs = import source {inherit system;};
            gnomeShell = versionPkgs.gnome-shell or versionPkgs.gnome.gnome-shell;
          in
            versionPkgs.mkShell {
              packages = [
                worktree
                versionPkgs.gjs
                versionPkgs.glib
                versionPkgs.libadwaita
                versionPkgs.xvfb-run
                gnomeShell
              ];
              shellHook = ''
                ${worktree.shellHook}
                export GNOME_SHELL_STORE=${gnomeShell}
                export GNOME_SHELL_EXTENSIONS_RESOURCE=${gnomeShell}/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource
              '';
            }
        )
        versionNixpkgs;
    in
      versionShells
      // {
        default = pkgs.mkShell {
          packages =
            buildPackages
            ++ formatterPkgs
            ++ [
              worktree
              pkgs.gjs
              pkgs.gnumake
              pkgs.libadwaita
              pkgs.xvfb-run
            ];
          shellHook = ''
            ${worktree.shellHook}
            shellGiPath=$(nix-store -qR ${pkgs.gnome-shell} | while IFS= read -r dependency; do
              find "$dependency/lib" -maxdepth 3 -type f -name '*.typelib' -printf '%h\n' 2>/dev/null
            done | sort -u | paste -sd:)
            export GI_TYPELIB_PATH="$shellGiPath"
            export GNOME_SHELL_EXTENSIONS_RESOURCE=${pkgs.gnome-shell}/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource
          '';
        };
      });
  };
}
