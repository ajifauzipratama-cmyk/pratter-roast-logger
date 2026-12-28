mod power;
mod serial;

use power::PowerManager;
use serial::SerialManager;
use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(SerialManager::default())
        .manage(PowerManager::default())
        .invoke_handler(tauri::generate_handler![
            serial::serial_list_devices,
            serial::serial_open,
            serial::serial_set_parameters,
            serial::serial_start_reading,
            serial::serial_stop_reading,
            serial::serial_write,
            serial::serial_close,
            power::power_keep_awake,
            power::power_allow_sleep,
            power::power_is_supported,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Roast Studio desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle.state::<SerialManager>().close_all();
            app_handle.state::<PowerManager>().allow_sleep();
        }
    });
}
