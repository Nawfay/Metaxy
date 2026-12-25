// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Fast-path CLI control mode (`mxy tabs / read / send / wait`):
    // talks to the running Metaxy instance over Unix socket and exits without initializing AppKit/WebKit.
    if std::env::args().nth(1).as_deref() == Some("--ctl") {
        std::process::exit(metaxy_lib::ctl_main());
    }
    metaxy_lib::run()
}
