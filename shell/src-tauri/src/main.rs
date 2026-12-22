// Prevents an additional console window on Windows in release builds; stdout
// is still delivered to the Host's pipe.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    dsh_plan_assistant_shell::run()
}
