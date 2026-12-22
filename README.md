# Pratter Roast Logger

Aplikasi Android ringan (*roast logger*) untuk memantau dan merekam profil sangrai mesin roasting **Pratter** (Basic/Autonics & PLC Series) melalui koneksi **Modbus RTU (RS485-to-USB OTG)**.

> **Catatan Keamanan (v1):** Aplikasi ini dirancang ketat dalam mode **READ-ONLY** (hanya membaca suhu menggunakan Function Code `0x03` dan `0x04`). Kontrol api (*burner*), *airflow*, dan kecepatan drum tetap dilakukan secara manual pada panel mesin.

## Tech Stack
- **Frontend:** Vite + Vanilla TypeScript + Tailwind CSS + Chart.js
- **Native Wrapper:** Capacitor 8 (Android)
- **Plugin:** `@leeskies/capacitor-usb-serial`, `@capacitor-community/keep-awake`
- **Build:** GitHub Actions (otomatis menghasilkan file debug `.apk`)

## Roadmap Pengembangan
- [ ] **Tahap 1:** Kerangka proyek Capacitor 8, tes deteksi USB OTG, dan *workflow* build APK.
- [ ] **Tahap 2:** *Parser* Modbus RTU (CRC-16, *read-only*) dan layar diagnostik TX/RX.
- [ ] **Tahap 3:** Antarmuka *logger* (Dark Industrial), grafik BT/ET/RoR, mode simulasi, dan tombol *event*.
- [ ] **Tahap 4:** Penyimpanan *offline* (*crash recovery*), ekspor CSV/JSON, dan sinkronisasi ke Google Sheets (`ROASTOPS // STUDIO`).

## Lisensi & Aturan Kode
Seluruh kode dan *parser* protokol ditulis ulang dari awal menggunakan pustaka berlisensi permisif (MIT). Tidak ada kode yang disalin dari repositori Artisan (AGPL-3.0).
