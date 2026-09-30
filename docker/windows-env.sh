# Sourced by docker/tauri-windows.sh and docker/smoke-windows.sh, inside
# docker/windows.Dockerfile: cargo pointed at the MinGW cross toolchain for
# Rust's x86_64-pc-windows-gnu, and one target directory under build/windows
# (the image's Rust is not the host's, so never src-tauri/target: appimage.sh
# says what sharing one did).
triple=x86_64-pc-windows-gnu
mingw=x86_64-w64-mingw32
sysroot=/usr/$mingw/sys-root/mingw
W=${app:?}/build/windows
mkdir -p "$W"
export CARGO_TARGET_DIR=$W/target
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=$mingw-gcc
export CC_x86_64_pc_windows_gnu=$mingw-gcc CXX_x86_64_pc_windows_gnu=$mingw-g++
export AR_x86_64_pc_windows_gnu=$mingw-ar
