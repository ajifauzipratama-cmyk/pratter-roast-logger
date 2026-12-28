use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serialport::{DataBits, Parity, SerialPort, SerialPortType, StopBits};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialDeviceInfo {
    pub device_id: String,
    pub device_name: String,
    pub vendor_id: Option<u16>,
    pub product_id: Option<u16>,
    pub serial_number: Option<String>,
    pub driver_type: String,
    pub port_count: u32,
    pub has_permission: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialLineParams {
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: f32,
    pub parity: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPortResult {
    pub port_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialDataPayload {
    port_id: String,
    data: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialErrorPayload {
    port_id: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialDetachedPayload {
    device_id: String,
}

struct OpenPort {
    device_id: String,
    writer: Box<dyn SerialPort>,
    stop_flag: Arc<AtomicBool>,
    reader_handle: Option<JoinHandle<()>>,
}

pub struct SerialManager {
    ports: Mutex<HashMap<String, OpenPort>>,
    next_port_seq: AtomicU64,
}

impl Default for SerialManager {
    fn default() -> Self {
        Self {
            ports: Mutex::new(HashMap::new()),
            next_port_seq: AtomicU64::new(1),
        }
    }
}

/// Defense-in-depth READ-ONLY Modbus RTU guard.
/// Only Function Codes 0x03 (Read Holding Registers) and 0x04 (Read Input Registers) are permitted.
pub fn validate_readonly_modbus_frame(data: &[u8]) -> Result<(), String> {
    if data.len() < 4 {
        return Err("Blocked non-read-only Modbus function code".to_string());
    }
    let fc = data[1];
    if fc != 0x03 && fc != 0x04 {
        return Err(format!(
            "Blocked non-read-only Modbus function code (0x{fc:02X})"
        ));
    }
    Ok(())
}

/// Returns true when an I/O error likely indicates the USB-to-RS485 adapter was disconnected.
pub fn is_detach_io_error(err: &std::io::Error) -> bool {
    if matches!(
        err.kind(),
        ErrorKind::PermissionDenied
            | ErrorKind::BrokenPipe
            | ErrorKind::NotConnected
            | ErrorKind::NotFound
            | ErrorKind::UnexpectedEof
    ) {
        return true;
    }

    if let Some(code) = err.raw_os_error() {
        // Common POSIX/Windows disconnect codes:
        // POSIX: ENOENT(2), EIO(5), ENXIO(6), ENODEV(19), EINVAL(22 on unplugged tty)
        // Windows: ERROR_ACCESS_DENIED(5), ERROR_GEN_FAILURE(31), ERROR_NO_SUCH_DEVICE(433), ERROR_DEVICE_NOT_CONNECTED(1167)
        if matches!(code, 2 | 5 | 6 | 19 | 22 | 31 | 433 | 1167) {
            return true;
        }
    }

    let msg = err.to_string().to_lowercase();
    msg.contains("no device")
        || msg.contains("nodevice")
        || msg.contains("access is denied")
        || msg.contains("not connected")
        || msg.contains("not functioning")
        || msg.contains("device removed")
}

fn map_data_bits(bits: u8) -> Result<DataBits, String> {
    match bits {
        5 => Ok(DataBits::Five),
        6 => Ok(DataBits::Six),
        7 => Ok(DataBits::Seven),
        8 => Ok(DataBits::Eight),
        other => Err(format!("Unsupported dataBits: {other} (expected 5, 6, 7, or 8)")),
    }
}

fn map_stop_bits(bits: f32) -> Result<StopBits, String> {
    if (bits - 1.0).abs() < f32::EPSILON {
        Ok(StopBits::One)
    } else if (bits - 2.0).abs() < f32::EPSILON {
        Ok(StopBits::Two)
    } else if (bits - 1.5).abs() < f32::EPSILON {
        Err("Stop bits 1.5 is not supported by desktop serial backend.".to_string())
    } else {
        Err(format!("Unsupported stopBits: {bits} (expected 1 or 2)"))
    }
}

fn map_parity(parity: &str) -> Result<Parity, String> {
    match parity.to_ascii_lowercase().as_str() {
        "none" => Ok(Parity::None),
        "odd" => Ok(Parity::Odd),
        "even" => Ok(Parity::Even),
        "mark" | "space" => Err(format!(
            "Parity '{parity}' is not supported by desktop serial backend."
        )),
        other => Err(format!(
            "Unsupported parity: {other} (expected none, odd, or even)"
        )),
    }
}

impl SerialManager {
    pub fn close_all(&self) {
        let entries: Vec<OpenPort> = {
            match self.ports.lock() {
                Ok(mut guard) => guard.drain().map(|(_, port)| port).collect(),
                Err(_) => return,
            }
        };

        // Never hold mutex while joining reader threads.
        for mut port in entries {
            port.stop_flag.store(true, Ordering::SeqCst);
            if let Some(handle) = port.reader_handle.take() {
                let _ = handle.join();
            }
            drop(port.writer);
        }
    }
}

#[tauri::command]
pub fn serial_list_devices() -> Result<Vec<SerialDeviceInfo>, String> {
    let available =
        serialport::available_ports().map_err(|e| format!("Failed to list serial ports: {e}"))?;

    let mut result = Vec::with_capacity(available.len());
    for port in available {
        let (device_name, vendor_id, product_id, serial_number, driver_type) =
            match port.port_type {
                SerialPortType::UsbPort(info) => {
                    let label = info
                        .product
                        .clone()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "USB Serial Port".to_string());
                    (
                        format!("{} — {}", port.port_name, label),
                        Some(info.vid),
                        Some(info.pid),
                        info.serial_number,
                        "USB".to_string(),
                    )
                }
                SerialPortType::PciPort => (
                    format!("{} — PCI Serial", port.port_name),
                    None,
                    None,
                    None,
                    "Serial".to_string(),
                ),
                SerialPortType::BluetoothPort => (
                    format!("{} — Bluetooth Serial", port.port_name),
                    None,
                    None,
                    None,
                    "Serial".to_string(),
                ),
                SerialPortType::Unknown => (
                    format!("{} — Serial Port", port.port_name),
                    None,
                    None,
                    None,
                    "Serial".to_string(),
                ),
            };

        result.push(SerialDeviceInfo {
            device_id: port.port_name,
            device_name,
            vendor_id,
            product_id,
            serial_number,
            driver_type,
            port_count: 1,
            has_permission: true,
        });
    }

    Ok(result)
}

#[tauri::command]
pub fn serial_open(
    state: State<'_, SerialManager>,
    device_id: String,
) -> Result<OpenPortResult, String> {
    let writer = serialport::new(&device_id, 9600)
        .data_bits(DataBits::Eight)
        .parity(Parity::None)
        .stop_bits(StopBits::One)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("Failed to open serial port '{device_id}': {e}"))?;

    let seq = state.next_port_seq.fetch_add(1, Ordering::Relaxed);
    let port_id = format!("port_{seq}");

    let mut guard = state
        .ports
        .lock()
        .map_err(|_| "SerialManager mutex poisoned".to_string())?;
    guard.insert(
        port_id.clone(),
        OpenPort {
            device_id,
            writer,
            stop_flag: Arc::new(AtomicBool::new(false)),
            reader_handle: None,
        },
    );

    Ok(OpenPortResult { port_id })
}

#[tauri::command]
pub fn serial_set_parameters(
    state: State<'_, SerialManager>,
    port_id: String,
    params: SerialLineParams,
) -> Result<(), String> {
    let data_bits = map_data_bits(params.data_bits)?;
    let stop_bits = map_stop_bits(params.stop_bits)?;
    let parity = map_parity(&params.parity)?;

    let mut guard = state
        .ports
        .lock()
        .map_err(|_| "SerialManager mutex poisoned".to_string())?;
    let port = guard
        .get_mut(&port_id)
        .ok_or_else(|| format!("Serial port not open: {port_id}"))?;

    port.writer
        .set_baud_rate(params.baud_rate)
        .map_err(|e| format!("Failed to set baud rate: {e}"))?;
    port.writer
        .set_data_bits(data_bits)
        .map_err(|e| format!("Failed to set data bits: {e}"))?;
    port.writer
        .set_stop_bits(stop_bits)
        .map_err(|e| format!("Failed to set stop bits: {e}"))?;
    port.writer
        .set_parity(parity)
        .map_err(|e| format!("Failed to set parity: {e}"))?;

    Ok(())
}

#[tauri::command]
pub fn serial_start_reading(
    app: AppHandle,
    state: State<'_, SerialManager>,
    port_id: String,
) -> Result<(), String> {
    let (mut reader, stop_flag, device_id) = {
        let mut guard = state
            .ports
            .lock()
            .map_err(|_| "SerialManager mutex poisoned".to_string())?;
        let port = guard
            .get_mut(&port_id)
            .ok_or_else(|| format!("Serial port not open: {port_id}"))?;

        if let Some(existing) = &port.reader_handle {
            if !existing.is_finished() {
                // Idempotent: do not double-spawn reader thread.
                return Ok(());
            }
            port.reader_handle.take();
        }

        let reader = port
            .writer
            .try_clone()
            .map_err(|e| format!("Failed to clone serial port for reading: {e}"))?;
        let stop_flag = Arc::new(AtomicBool::new(false));
        port.stop_flag = Arc::clone(&stop_flag);
        (reader, stop_flag, port.device_id.clone())
    };

    let event_port_id = port_id.clone();
    let handle = thread::spawn(move || {
        let mut buf = [0u8; 256];
        while !stop_flag.load(Ordering::SeqCst) {
            match reader.read(&mut buf) {
                Ok(n) if n > 0 => {
                    let _ = app.emit(
                        "serial:data",
                        SerialDataPayload {
                            port_id: event_port_id.clone(),
                            data: buf[..n].to_vec(),
                        },
                    );
                }
                Ok(_) => {
                    // Zero-byte read; continue until stopped.
                }
                Err(ref e)
                    if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) =>
                {
                    // Short timeout lets thread observe stop_flag promptly.
                }
                Err(e) => {
                    if stop_flag.load(Ordering::SeqCst) {
                        break;
                    }
                    let message = e.to_string();
                    let _ = app.emit(
                        "serial:error",
                        SerialErrorPayload {
                            port_id: event_port_id.clone(),
                            message,
                        },
                    );
                    if is_detach_io_error(&e) {
                        let _ = app.emit(
                            "serial:detached",
                            SerialDetachedPayload {
                                device_id: device_id.clone(),
                            },
                        );
                        break;
                    }
                }
            }
        }
    });

    let mut guard = state
        .ports
        .lock()
        .map_err(|_| "SerialManager mutex poisoned".to_string())?;
    if let Some(port) = guard.get_mut(&port_id) {
        port.reader_handle = Some(handle);
    } else {
        // Port was closed while spawning reader thread; stop and join safely outside lock.
        drop(guard);
        let _ = handle.join();
    }

    Ok(())
}

#[tauri::command]
pub fn serial_stop_reading(
    state: State<'_, SerialManager>,
    port_id: String,
) -> Result<(), String> {
    let (stop_flag, handle) = {
        let mut guard = state
            .ports
            .lock()
            .map_err(|_| "SerialManager mutex poisoned".to_string())?;
        let Some(port) = guard.get_mut(&port_id) else {
            return Ok(());
        };
        (Arc::clone(&port.stop_flag), port.reader_handle.take())
    };

    // Release mutex BEFORE joining reader thread to prevent deadlock.
    stop_flag.store(true, Ordering::SeqCst);
    if let Some(join_handle) = handle {
        let _ = join_handle.join();
    }
    Ok(())
}

#[tauri::command]
pub fn serial_write(
    state: State<'_, SerialManager>,
    port_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    // Defense-in-depth READ-ONLY guard before touching hardware port.
    validate_readonly_modbus_frame(&data)?;

    let mut guard = state
        .ports
        .lock()
        .map_err(|_| "SerialManager mutex poisoned".to_string())?;
    let port = guard
        .get_mut(&port_id)
        .ok_or_else(|| format!("Serial port not open: {port_id}"))?;

    port.writer
        .write_all(&data)
        .map_err(|e| format!("Failed to write to serial port: {e}"))?;
    port.writer
        .flush()
        .map_err(|e| format!("Failed to flush serial port: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn serial_close(state: State<'_, SerialManager>, port_id: String) -> Result<(), String> {
    let removed = {
        let mut guard = state
            .ports
            .lock()
            .map_err(|_| "SerialManager mutex poisoned".to_string())?;
        guard.remove(&port_id)
    };

    // Release mutex BEFORE joining reader thread to prevent deadlock.
    if let Some(mut port) = removed {
        port.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = port.reader_handle.take() {
            let _ = handle.join();
        }
        drop(port.writer);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{is_detach_io_error, validate_readonly_modbus_frame};
    use std::io::{Error, ErrorKind};

    #[test]
    fn allows_readonly_modbus_fc_03_and_04() {
        let fc03 = [0x01, 0x03, 0x03, 0xE8, 0x00, 0x01, 0x04, 0x7A];
        let fc04 = [0x01, 0x04, 0x03, 0xE8, 0x00, 0x01, 0xB0, 0x7A];
        assert!(validate_readonly_modbus_frame(&fc03).is_ok());
        assert!(validate_readonly_modbus_frame(&fc04).is_ok());
    }

    #[test]
    fn blocks_write_and_unknown_modbus_function_codes() {
        for fc in [0x01u8, 0x02, 0x05, 0x06, 0x0F, 0x10, 0x17, 0xFF] {
            let frame = [0x01, fc, 0x03, 0xE8, 0x00, 0x01, 0x00, 0x00];
            let err = validate_readonly_modbus_frame(&frame).unwrap_err();
            assert!(
                err.contains("Blocked non-read-only"),
                "Unexpected error for FC 0x{fc:02X}: {err}"
            );
        }
    }

    #[test]
    fn blocks_short_modbus_frames() {
        assert!(validate_readonly_modbus_frame(&[]).is_err());
        assert!(validate_readonly_modbus_frame(&[0x01, 0x04]).is_err());
        assert!(validate_readonly_modbus_frame(&[0x01, 0x04, 0x03]).is_err());
    }

    #[test]
    fn detects_detach_io_errors_and_ignores_timeout() {
        assert!(is_detach_io_error(&Error::new(
            ErrorKind::PermissionDenied,
            "Access denied"
        )));
        assert!(is_detach_io_error(&Error::new(
            ErrorKind::BrokenPipe,
            "Pipe broken"
        )));
        assert!(is_detach_io_error(&Error::new(
            ErrorKind::NotConnected,
            "Device not connected"
        )));
        assert!(is_detach_io_error(&Error::new(
            ErrorKind::NotFound,
            "Port missing"
        )));
        assert!(is_detach_io_error(&Error::new(
            ErrorKind::Other,
            "NoDevice: USB adapter removed"
        )));

        assert!(!is_detach_io_error(&Error::new(
            ErrorKind::TimedOut,
            "Operation timed out"
        )));
    }
}
