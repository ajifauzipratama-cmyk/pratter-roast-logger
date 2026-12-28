# AGENTS.md — Pratter Roast Logger

Aturan permanen proyek ini wajib dipatuhi pada seluruh tahap pengembangan.

## 1. Keamanan Protokol Modbus RTU (READ-ONLY)
- Komunikasi Modbus RTU **wajib hard-coded READ-ONLY**.
- **Hanya** Function Code `0x03` (Read Holding Registers) dan `0x04` (Read Input Registers) yang diizinkan.
- **Wajib blokir** seluruh Function Code tulis: `0x05`, `0x06`, `0x0F`, `0x10` (serta FC tulis lainnya).
- Kontrol burner/api, airflow, dan kecepatan drum tetap dilakukan secara manual pada panel mesin.

## 2. Kepatuhan Lisensi (Bebas AGPL)
- **Dilarang** menyalin, mengadaptasi langsung, atau mengutip kode dari repositori **Artisan** (AGPL-3.0) maupun proyek berlisensi AGPL lainnya.
- Seluruh kode aplikasi dan parser protokol harus ditulis bersih dari awal dengan pustaka berlisensi permisif (MIT-compatible).

## 3. Pengerjaan Modular per Tahap
- Kerjakan perubahan secara modular dan terfokus (*patching*) sesuai tahapan roadmap aktif.
- Jangan menambahkan fitur dari tahap berikutnya (mis. parser Modbus, grafik Chart.js, atau sinkronisasi eksternal) sebelum diminta.

## 4. Gaya Antarmuka (Dark Industrial)
- Gunakan tema **Dark Industrial** berkontras tinggi yang nyaman dibaca di lingkungan ruang sangrai.
- Gunakan font **monospace** untuk angka telemetri, ID perangkat, dan log diagnostik.
- Hormati area aman layar Android WebView dengan `env(safe-area-inset-top)` dan `env(safe-area-inset-bottom)`.

## 5. Kerahasiaan & Konfigurasi
- **Jangan pernah** menyimpan URL endpoint privat (mis. Google Apps Script/Sheets URL), API key, token, keystore, atau kredensial rahasia di dalam repositori.

## 6. Isolasi Adapter Platform
- Seluruh akses ke plugin native (serial, filesystem/share, keep-awake, deteksi runtime) **wajib melalui `src/platform/`**.
- File di luar `src/platform/` dilarang mengimpor langsung paket `@capacitor/*`, `@capacitor-community/*`, `@leeskies/*`, maupun `@tauri-apps/*` agar kode tetap siap lintas platform (Android Capacitor + Desktop Tauri v2).

## 7. Keamanan Backend Desktop (Tauri v2)
- `src-tauri/capabilities/default.json` wajib memakai izin minimal (`core:default`, `dialog:allow-save`, `fs:allow-write-file`, `fs:allow-write-text-file`) tanpa membuka akses filesystem bebas atau domain eksternal di CSP.
- Backend Rust (`src-tauri/src/serial.rs`) wajib mempertahankan guard *defense-in-depth* READ-ONLY yang menolak seluruh frame `< 4` byte atau Function Code selain `0x03`/`0x04` sebelum menulis ke port serial.
- Jangan memaksakan build Gradle atau bundle Tauri penuh di sandbox jika SDK/toolchain target tidak tersedia; kompilasi APK dan installer Windows `.exe` dijalankan lewat GitHub Actions.
