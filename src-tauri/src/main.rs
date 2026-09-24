//! The desktop binary: the application lives in the library (`app.rs`), so
//! that Android's activity can start the same code as a shared library.

// A release build must not also open a console window on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    anotherim_tacky::app::run();
}
