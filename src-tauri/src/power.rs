use std::sync::Mutex;

use keepawake::KeepAwake;
use tauri::State;

pub struct PowerManager {
    handle: Mutex<Option<KeepAwake>>,
}

impl Default for PowerManager {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
        }
    }
}

impl PowerManager {
    pub fn keep_awake(&self) -> Result<(), String> {
        let mut guard = self
            .handle
            .lock()
            .map_err(|_| "PowerManager mutex poisoned".to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let awake = keepawake::Builder::default()
            .display(true)
            .idle(true)
            .reason("Roast Studio active session")
            .app_name("Roast Studio")
            .create()
            .map_err(|e| format!("Failed to enable keep-awake: {e}"))?;
        *guard = Some(awake);
        Ok(())
    }

    pub fn allow_sleep(&self) {
        if let Ok(mut guard) = self.handle.lock() {
            *guard = None;
        }
    }
}

#[tauri::command]
pub fn power_keep_awake(state: State<'_, PowerManager>) -> Result<(), String> {
    state.keep_awake()
}

#[tauri::command]
pub fn power_allow_sleep(state: State<'_, PowerManager>) {
    state.allow_sleep();
}

#[tauri::command]
pub fn power_is_supported() -> bool {
    true
}
