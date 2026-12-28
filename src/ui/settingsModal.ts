import {
  DEFAULT_MODULATOR_PRESETS,
  MODBUS_PRESETS,
  getPresetConfig,
  parseModulatorPresetString,
  sanitizeConfig,
  type BaudRate,
  type ModbusConfig,
  type PresetId,
  type RorWindowSec,
  type SerialParity,
  type SerialStopBits,
  type TempDivider,
} from '../core/profiles.ts';
import type { ReadFunctionCode } from '../core/modbus.ts';

export interface SettingsModalController {
  open: (currentConfig: ModbusConfig) => void;
  close: () => void;
}

export interface SettingsModalOptions {
  onSave: (config: ModbusConfig) => void;
  onTestAudio?: () => void;
}

function createLabel(text: string, htmlFor: string): HTMLLabelElement {
  const label = document.createElement('label');
  label.htmlFor = htmlFor;
  label.className = 'mb-1 block text-xs font-medium text-zinc-300';
  label.textContent = text;
  return label;
}

function createSelect(
  id: string,
  options: Array<{ value: string; label: string }>,
): HTMLSelectElement {
  const select = document.createElement('select');
  select.id = id;
  select.className =
    'font-mono-tech w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  for (const opt of options) {
    const el = document.createElement('option');
    el.value = opt.value;
    el.textContent = opt.label;
    select.append(el);
  }
  return select;
}

function createNumberInput(
  id: string,
  min: number,
  max: number,
  step = 1,
): HTMLInputElement {
  const input = document.createElement('input');
  input.id = id;
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.inputMode = 'decimal';
  input.className =
    'font-mono-tech w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  return input;
}

function wrapField(labelText: string, control: HTMLElement): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.append(createLabel(labelText, control.id), control);
  return wrap;
}

function createToggleRow(
  id: string,
  titleText: string,
  descText: string,
): { row: HTMLDivElement; input: HTMLInputElement } {
  const row = document.createElement('div');
  row.className =
    'flex items-center justify-between gap-3 rounded-md border border-zinc-800 bg-[#0d1117] px-3 py-2';

  const label = document.createElement('label');
  label.htmlFor = id;
  label.className = 'cursor-pointer';

  const title = document.createElement('div');
  title.className = 'text-xs font-semibold text-zinc-100';
  title.textContent = titleText;

  const desc = document.createElement('div');
  desc.className = 'text-[11px] text-zinc-400';
  desc.textContent = descText;

  label.append(title, desc);

  const input = document.createElement('input');
  input.id = id;
  input.type = 'checkbox';
  input.className = 'h-5 w-5 shrink-0 cursor-pointer accent-amber-500';

  row.append(label, input);
  return { row, input };
}

export function createSettingsModal(
  options: SettingsModalOptions,
): SettingsModalController {
  const { onSave, onTestAudio } = options;

  const dialog = document.createElement('dialog');
  dialog.className = 'industrial-dialog';
  dialog.setAttribute('aria-labelledby', 'settings-modal-title');
  dialog.style.backgroundColor = '#13171d';
  dialog.style.color = '#f4f4f5';

  const form = document.createElement('form');
  form.className = 'flex flex-col';
  form.noValidate = true;

  // Header
  const header = document.createElement('div');
  header.className =
    'flex items-center justify-between border-b border-zinc-800 px-5 py-3.5';

  const titleWrap = document.createElement('div');
  const title = document.createElement('h2');
  title.id = 'settings-modal-title';
  title.className = 'text-base font-bold text-zinc-100';
  title.textContent = 'Pengaturan Modbus, Smart Assist & Auto-Events';
  const sub = document.createElement('p');
  sub.className = 'text-xs text-zinc-400';
  sub.textContent = 'READ-ONLY: Hanya Function Code 0x03 & 0x04 yang diizinkan.';
  titleWrap.append(title, sub);

  const closeX = document.createElement('button');
  closeX.type = 'button';
  closeX.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-500 hover:text-white';
  closeX.textContent = 'Tutup';
  closeX.addEventListener('click', () => dialog.close());

  header.append(titleWrap, closeX);

  // Body
  const body = document.createElement('div');
  body.className = 'space-y-4 px-5 py-4';

  const errorBanner = document.createElement('div');
  errorBanner.className =
    'hidden rounded-md border border-red-500/50 bg-red-950/50 px-3 py-2 text-xs text-red-200';
  errorBanner.setAttribute('role', 'alert');

  // === Section A: Logger & Smart Assist ===
  const smartBox = document.createElement('div');
  smartBox.className =
    'space-y-3 rounded-md border border-amber-500/35 bg-[#0f1318] p-3.5';

  const smartTitle = document.createElement('h3');
  smartTitle.className =
    'text-xs font-semibold uppercase tracking-wider text-amber-400';
  smartTitle.textContent = 'Logger & Smart Assist (Offline)';

  const etToggle = createToggleRow(
    'cfg-enable-et',
    'Sensor ET Aktif (dual-sensor)',
    'Matikan untuk konfigurasi single-sensor BT agar polling ET tidak timeout.',
  );

  const dtrWrap = document.createElement('div');
  dtrWrap.className = 'space-y-1.5';
  const dtrTop = document.createElement('div');
  dtrTop.className = 'flex flex-wrap items-center justify-between gap-2';
  const dtrLabel = createLabel('Target DTR% (5–40%)', 'cfg-target-dtr');
  dtrLabel.className = 'block text-xs font-medium text-zinc-300';

  const dtrPresetRow = document.createElement('div');
  dtrPresetRow.className = 'flex flex-wrap gap-1.5';
  const targetDtrInput = createNumberInput('cfg-target-dtr', 5, 40, 0.5);

  const dtrPresets = [
    { label: 'Filter 16%', value: 16 },
    { label: 'Omni 18%', value: 18 },
    { label: 'Espresso 21%', value: 21 },
  ];
  for (const preset of dtrPresets) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className =
      'font-mono-tech cursor-pointer rounded border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20';
    chip.textContent = preset.label;
    chip.addEventListener('click', () => {
      targetDtrInput.value = String(preset.value);
    });
    dtrPresetRow.append(chip);
  }
  dtrTop.append(dtrLabel, dtrPresetRow);
  dtrWrap.append(dtrTop, targetDtrInput);

  const rorWindowSelect = createSelect('cfg-ror-window', [
    { value: '30', label: '30 detik (responsif)' },
    { value: '60', label: '60 detik (lebih halus)' },
  ]);

  const smartGrid = document.createElement('div');
  smartGrid.className = 'grid grid-cols-1 gap-3 sm:grid-cols-2';
  smartGrid.append(dtrWrap, wrapField('RoR Window', rorWindowSelect));

  const audioRowWrap = document.createElement('div');
  audioRowWrap.className = 'flex flex-wrap items-center gap-2';
  const audioToggle = createToggleRow(
    'cfg-audio-alert',
    'Audio Alert (TTS / Beep)',
    'Umumkan Auto-Event, Pengingat FC, countdown drop, dan beep Crash/Flick.',
  );
  audioToggle.row.classList.add('flex-1', 'min-w-[220px]');

  const testAudioBtn = document.createElement('button');
  testAudioBtn.type = 'button';
  testAudioBtn.className =
    'cursor-pointer rounded-md border border-cyan-500/60 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-300 transition hover:bg-cyan-500/25';
  testAudioBtn.textContent = 'Test Audio';
  testAudioBtn.addEventListener('click', () => {
    onTestAudio?.();
  });
  audioRowWrap.append(audioToggle.row, testAudioBtn);

  const modPresetWrap = document.createElement('div');
  modPresetWrap.className = 'space-y-2 border-t border-zinc-800/80 pt-2.5';
  const modPresetTitle = document.createElement('div');
  modPresetTitle.className =
    'text-[11px] font-semibold uppercase tracking-wider text-zinc-300';
  modPresetTitle.textContent = 'Preset Modulator (Gas / Airflow / Drum)';

  const createTextPresetInput = (id: string, placeholder: string) => {
    const inp = document.createElement('input');
    inp.id = id;
    inp.type = 'text';
    inp.placeholder = placeholder;
    inp.className =
      'font-mono-tech w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
    return inp;
  };
  const modGasInput = createTextPresetInput('cfg-mod-gas', '0, 20, 40, 60, 80, 100');
  const modAirInput = createTextPresetInput('cfg-mod-air', '0, 25, 50, 75, 100');
  const modDrumInput = createTextPresetInput('cfg-mod-drum', '40, 50, 60');

  const modGrid = document.createElement('div');
  modGrid.className = 'grid grid-cols-1 gap-2.5 sm:grid-cols-3';
  modGrid.append(
    wrapField('Gas (0–100)', modGasInput),
    wrapField('Airflow (0–100)', modAirInput),
    wrapField('Drum (0–100)', modDrumInput),
  );
  const modHint = document.createElement('p');
  modHint.className = 'text-[11px] text-zinc-400';
  modHint.textContent =
    'Pisahkan dengan koma (angka 0–100). Jika kosong/tidak valid, kembali ke preset default.';
  modPresetWrap.append(modPresetTitle, modGrid, modHint);

  smartBox.append(smartTitle, etToggle.row, smartGrid, audioRowWrap, modPresetWrap);

  // === Section B: Auto-Events (v0.3.1-stage3) ===
  const autoBox = document.createElement('div');
  autoBox.className =
    'space-y-3 rounded-md border border-cyan-500/35 bg-[#0f1318] p-3.5';

  const autoTitle = document.createElement('h3');
  autoTitle.className =
    'text-xs font-semibold uppercase tracking-wider text-cyan-400';
  autoTitle.textContent = 'Auto-Events (Deteksi Otomatis & Backdate)';

  // Auto-Charge
  const autoChargeToggle = createToggleRow(
    'cfg-auto-charge',
    'Auto-Charge (+ Backdate)',
    'Deteksi penurunan BT tajam dari suhu preheat dan tarik mundur ke titik puncak.',
  );
  const autoChargeMinInput = createNumberInput('cfg-ac-min', 80, 250, 1);
  const autoChargeDropInput = createNumberInput('cfg-ac-drop', 2, 15, 0.5);
  const autoChargeWinInput = createNumberInput('cfg-ac-win', 2, 10, 1);
  const autoChargeGrid = document.createElement('div');
  autoChargeGrid.className = 'grid grid-cols-1 gap-2.5 sm:grid-cols-3';
  autoChargeGrid.append(
    wrapField('Min Preheat (°C)', autoChargeMinInput),
    wrapField('Drop ≥ (°C)', autoChargeDropInput),
    wrapField('Jendela (detik)', autoChargeWinInput),
  );

  // Auto-Dry End
  const autoDryEndToggle = createToggleRow(
    'cfg-auto-de',
    'Auto-Dry End (pasca-TP)',
    'Tandai DE otomatis saat BT naik melewati ambang suhu setelah Turning Point.',
  );
  const autoDryEndTempInput = createNumberInput('cfg-de-temp', 120, 180, 0.5);

  // FC Reminder & Optional Auto-FC
  const autoFcRemToggle = createToggleRow(
    'cfg-fc-rem',
    'Pengingat FC Semi-Otomatis',
    'Sorot tombol "Sudah FC?" & bunyikan pengingat 1x (tanpa mencatat FC otomatis).',
  );
  const autoFcRemTempInput = createNumberInput('cfg-fc-rem-temp', 170, 215, 0.5);

  const autoFcToggle = createToggleRow(
    'cfg-auto-fc',
    'Auto FC Start (opsional)',
    'Mati secara default karena suhu FC berbeda tiap jenis biji kopi.',
  );
  const autoFcTempInput = createNumberInput('cfg-fc-temp', 175, 220, 0.5);

  const midTempGrid = document.createElement('div');
  midTempGrid.className = 'grid grid-cols-1 gap-2.5 sm:grid-cols-3';
  midTempGrid.append(
    wrapField('Suhu Dry End (°C)', autoDryEndTempInput),
    wrapField('Suhu Pengingat FC (°C)', autoFcRemTempInput),
    wrapField('Suhu Auto FC (°C)', autoFcTempInput),
  );

  // Auto-Drop & Auto-End (COOLING)
  const autoDropToggle = createToggleRow(
    'cfg-auto-drop',
    'Auto-Drop (+ Backdate)',
    'Deteksi dump drop tajam di akhir sangrai dan tarik mundur ke suhu puncak.',
  );
  const autoDropReqFcToggle = createToggleRow(
    'cfg-ad-req-fc',
    'Wajib FC sebelum Auto-Drop',
    'Mencegah drop palsu sebelum First Crack tercatat.',
  );
  const autoDropMinSecInput = createNumberInput('cfg-ad-min-sec', 60, 900, 10);
  const autoDropDropInput = createNumberInput('cfg-ad-drop', 2, 20, 0.5);
  const autoDropWinInput = createNumberInput('cfg-ad-win', 1, 10, 1);
  const autoDropLookbackInput = createNumberInput('cfg-ad-lookback', 5, 45, 1);
  const autoEndDelayInput = createNumberInput('cfg-auto-end-sec', 0, 300, 5);

  const autoDropGrid = document.createElement('div');
  autoDropGrid.className = 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5';
  autoDropGrid.append(
    wrapField('Min Durasi (dtk)', autoDropMinSecInput),
    wrapField('Drop ≥ (°C)', autoDropDropInput),
    wrapField('Jendela (dtk)', autoDropWinInput),
    wrapField('Lookback Puncak (dtk)', autoDropLookbackInput),
    wrapField('Auto-End Cooling (dtk)', autoEndDelayInput),
  );

  const autoNote = document.createElement('p');
  autoNote.className = 'text-[11px] leading-relaxed text-zinc-400';
  autoNote.textContent =
    'Lookback Puncak: rentang tarik mundur mencari puncak suhu tertinggi saat drop. Auto FC Start dimatikan secara default karena suhu FC berbeda tiap biji. Auto-End = 0 detik berarti sesi langsung selesai (FINISHED) saat DROP.';

  autoBox.append(
    autoTitle,
    autoChargeToggle.row,
    autoChargeGrid,
    autoDryEndToggle.row,
    autoFcRemToggle.row,
    autoFcToggle.row,
    midTempGrid,
    autoDropToggle.row,
    autoDropReqFcToggle.row,
    autoDropGrid,
    autoNote,
  );

  // === Section C: Preset & Serial Line ===
  const presetSelect = createSelect(
    'cfg-preset',
    MODBUS_PRESETS.map((p) => ({ value: p.id, label: p.label })),
  );

  const baudSelect = createSelect('cfg-baud', [
    { value: '4800', label: '4800' },
    { value: '9600', label: '9600' },
    { value: '19200', label: '19200' },
    { value: '38400', label: '38400' },
  ]);

  const paritySelect = createSelect('cfg-parity', [
    { value: 'none', label: 'None (N)' },
    { value: 'even', label: 'Even (E)' },
    { value: 'odd', label: 'Odd (O)' },
  ]);

  const stopBitsSelect = createSelect('cfg-stop-bits', [
    { value: '1', label: '1 bit' },
    { value: '2', label: '2 bits' },
  ]);

  const fcSelect = createSelect('cfg-fc', [
    { value: '4', label: '0x04 — Read Input Registers' },
    { value: '3', label: '0x03 — Read Holding Registers' },
  ]);

  function parseStrictInt(raw: string, min: number, max: number): number | null {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const num = Number(trimmed);
    return Number.isInteger(num) && num >= min && num <= max ? num : null;
  }

  const btSlaveInput = createNumberInput('cfg-bt-slave', 1, 247, 1);
  const btRegInput = createNumberInput('cfg-bt-reg', 0, 65535, 1);
  const etSlaveInput = createNumberInput('cfg-et-slave', 1, 247, 1);
  etSlaveInput.required = false;
  etSlaveInput.placeholder = 'Ikuti BT';
  const etRegInput = createNumberInput('cfg-et-reg', 0, 65535, 1);

  const dividerSelect = createSelect('cfg-divider', [
    { value: '1', label: '1 (contoh: 198)' },
    { value: '10', label: '10 (contoh: 198.4)' },
    { value: '100', label: '100 (contoh: 19.84)' },
  ]);

  const signedSelect = createSelect('cfg-signed', [
    { value: 'true', label: 'Signed (int16)' },
    { value: 'false', label: 'Unsigned (uint16)' },
  ]);

  const pollInput = createNumberInput('cfg-poll-ms', 250, 10000, 50);
  const timeoutInput = createNumberInput('cfg-timeout-ms', 100, 3000, 50);
  const turnaroundInput = createNumberInput('cfg-turnaround-ms', 20, 1000, 10);

  const serialGrid = document.createElement('div');
  serialGrid.className = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4';
  serialGrid.append(
    wrapField('Baud Rate', baudSelect),
    wrapField('Parity', paritySelect),
    wrapField('Stop Bits', stopBitsSelect),
    wrapField('Function Code (RO)', fcSelect),
  );

  // Registers + Swap button
  const regBox = document.createElement('div');
  regBox.className =
    'space-y-3 rounded-md border border-zinc-800 bg-[#0f1318] p-3.5';

  const regHeader = document.createElement('div');
  regHeader.className = 'flex flex-wrap items-center justify-between gap-2';
  const regTitle = document.createElement('span');
  regTitle.className =
    'text-xs font-semibold uppercase tracking-wider text-zinc-300';
  regTitle.textContent = 'Pemetaan Slave ID & Register BT / ET';

  const swapBtn = document.createElement('button');
  swapBtn.type = 'button';
  swapBtn.className =
    'cursor-pointer rounded border border-amber-500/50 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20';
  swapBtn.textContent = 'Tukar BT <-> ET';
  swapBtn.addEventListener('click', () => {
    const btSlaveOk = parseStrictInt(btSlaveInput.value, 1, 247);
    const etSlaveOk = parseStrictInt(etSlaveInput.value, 1, 247);
    const btRegOk = parseStrictInt(btRegInput.value, 0, 65535);
    const etRegOk = parseStrictInt(etRegInput.value, 0, 65535);
    let swapped = false;
    if (btSlaveOk !== null && etSlaveOk !== null) {
      btSlaveInput.value = String(etSlaveOk);
      etSlaveInput.value = String(btSlaveOk);
      swapped = true;
    }
    if (btRegOk !== null && etRegOk !== null) {
      btRegInput.value = String(etRegOk);
      etRegInput.value = String(btRegOk);
      swapped = true;
    }
    if (swapped) {
      presetSelect.value = 'custom';
    }
  });

  regHeader.append(regTitle, swapBtn);

  const regGrid = document.createElement('div');
  regGrid.className = 'grid grid-cols-2 gap-3 sm:grid-cols-4';
  const etSlaveWrap = wrapField('Slave ID ET (1–247)', etSlaveInput);
  const etSlaveHint = document.createElement('p');
  etSlaveHint.className = 'mt-1 text-[10px] leading-snug text-zinc-400';
  etSlaveHint.textContent =
    '1–247. Samakan dengan Slave ID BT jika pakai 1 PID/PLC. Kosongkan untuk mengikuti Slave ID BT.';
  etSlaveWrap.append(etSlaveHint);
  const etRegWrap = wrapField('ET Register (0-based)', etRegInput);
  regGrid.append(
    wrapField('Slave ID BT (1–247)', btSlaveInput),
    wrapField('BT Register (0-based)', btRegInput),
    etSlaveWrap,
    etRegWrap,
  );

  function syncEtFieldHint(): void {
    const enabled = etToggle.input.checked;
    etSlaveInput.disabled = !enabled;
    etRegInput.disabled = !enabled;
    etSlaveWrap.classList.toggle('opacity-50', !enabled);
    etRegWrap.classList.toggle('opacity-50', !enabled);
  }
  etToggle.input.addEventListener('change', syncEtFieldHint);

  const regNote = document.createElement('p');
  regNote.className = 'text-xs text-zinc-400';
  regNote.textContent =
    'Catatan: Alamat register 0-based (mis. 1000 = 301001). Saat Sensor ET nonaktif, polling ET dilewati sehingga siklus lebih cepat dan bebas timeout.';

  regBox.append(regHeader, regGrid, regNote);

  const miscGrid = document.createElement('div');
  miscGrid.className = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5';
  miscGrid.append(
    wrapField('Divider Suhu', dividerSelect),
    wrapField('Format Data', signedSelect),
    wrapField('Poll Interval (ms)', pollInput),
    wrapField('Timeout (ms)', timeoutInput),
    wrapField('Turnaround (ms)', turnaroundInput),
  );

  // === Section D: Tentang & Keamanan ===
  const aboutBox = document.createElement('div');
  aboutBox.className =
    'space-y-1.5 rounded-md border border-zinc-800 bg-[#0d1117] p-3.5 text-xs text-zinc-400';

  const aboutTitle = document.createElement('h3');
  aboutTitle.className =
    'text-xs font-semibold uppercase tracking-wider text-zinc-300';
  aboutTitle.textContent = 'Tentang & Keamanan · Roast Studio v0.5.3';

  const safetyText = document.createElement('p');
  safetyText.className = 'leading-relaxed text-zinc-300';
  safetyText.textContent =
    'Aplikasi ini bersifat READ-ONLY (hanya Function Code 0x03 & 0x04 untuk membaca suhu). Aplikasi bukan pengendali burner, airflow, maupun drum. Jangan pernah meninggalkan mesin sangrai menyala tanpa pengawasan operator.';

  const licenseText = document.createElement('p');
  licenseText.className = 'leading-relaxed text-zinc-400';
  licenseText.textContent =
    'Komponen open-source berlisensi MIT: Chart.js, Capacitor (@capacitor/core, @capacitor/android, @capacitor/filesystem, @capacitor/share), @leeskies/capacitor-usb-serial, dan @capacitor-community/keep-awake.';

  aboutBox.append(aboutTitle, safetyText, licenseText);

  body.append(
    errorBanner,
    smartBox,
    autoBox,
    wrapField('Preset Mesin Modbus', presetSelect),
    serialGrid,
    regBox,
    miscGrid,
    aboutBox,
  );

  // Footer
  const footer = document.createElement('div');
  footer.className =
    'flex items-center justify-end gap-2.5 border-t border-zinc-800 px-5 py-3.5';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className =
    'cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 hover:border-zinc-500';
  cancelBtn.textContent = 'Batal';
  cancelBtn.addEventListener('click', () => dialog.close());

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className =
    'cursor-pointer rounded-md bg-amber-500 px-4 py-2 text-sm font-bold text-zinc-950 hover:bg-amber-400';
  saveBtn.textContent = 'Simpan & Terapkan';

  footer.append(cancelBtn, saveBtn);
  form.append(header, body, footer);
  dialog.append(form);
  document.body.append(dialog);

  let activeSnapshot: ModbusConfig | null = null;

  function readAutoFieldsFromInputs() {
    return {
      autoChargeEnabled: autoChargeToggle.input.checked,
      autoChargeMinPreheatC: Number(autoChargeMinInput.value),
      autoChargeDropC: Number(autoChargeDropInput.value),
      autoChargeWindowSec: Number(autoChargeWinInput.value),
      autoDryEndEnabled: autoDryEndToggle.input.checked,
      autoDryEndTempC: Number(autoDryEndTempInput.value),
      autoFcReminderEnabled: autoFcRemToggle.input.checked,
      autoFcReminderTempC: Number(autoFcRemTempInput.value),
      autoFcEnabled: autoFcToggle.input.checked,
      autoFcTempC: Number(autoFcTempInput.value),
      autoDropEnabled: autoDropToggle.input.checked,
      autoDropRequireFc: autoDropReqFcToggle.input.checked,
      autoDropMinSec: Number(autoDropMinSecInput.value),
      autoDropDropC: Number(autoDropDropInput.value),
      autoDropWindowSec: Number(autoDropWinInput.value),
      autoDropPeakLookbackSec: Number(autoDropLookbackInput.value),
      autoEndDelaySec: Number(autoEndDelayInput.value),
    };
  }

  function applyToInputs(cfg: ModbusConfig): void {
    presetSelect.value = cfg.presetId;
    baudSelect.value = String(cfg.baudRate);
    paritySelect.value = cfg.parity;
    stopBitsSelect.value = String(cfg.stopBits);
    fcSelect.value = String(cfg.fc);
    btSlaveInput.value = String(cfg.btSlaveId);
    btRegInput.value = String(cfg.btRegister);
    etSlaveInput.value = String(cfg.etSlaveId);
    etRegInput.value = String(cfg.etRegister);
    dividerSelect.value = String(cfg.divider);
    signedSelect.value = cfg.signed ? 'true' : 'false';
    pollInput.value = String(cfg.pollIntervalMs);
    timeoutInput.value = String(cfg.timeoutMs);
    turnaroundInput.value = String(cfg.turnaroundDelayMs);
    etToggle.input.checked = cfg.enableEt;
    targetDtrInput.value = String(cfg.targetDtrPct);
    rorWindowSelect.value = String(cfg.rorWindowSec);
    audioToggle.input.checked = cfg.audioAlertEnabled;
    modGasInput.value = cfg.modulatorPresets.gas.join(', ');
    modAirInput.value = cfg.modulatorPresets.airflow.join(', ');
    modDrumInput.value = cfg.modulatorPresets.drum.join(', ');

    autoChargeToggle.input.checked = cfg.autoChargeEnabled;
    autoChargeMinInput.value = String(cfg.autoChargeMinPreheatC);
    autoChargeDropInput.value = String(cfg.autoChargeDropC);
    autoChargeWinInput.value = String(cfg.autoChargeWindowSec);
    autoDryEndToggle.input.checked = cfg.autoDryEndEnabled;
    autoDryEndTempInput.value = String(cfg.autoDryEndTempC);
    autoFcRemToggle.input.checked = cfg.autoFcReminderEnabled;
    autoFcRemTempInput.value = String(cfg.autoFcReminderTempC);
    autoFcToggle.input.checked = cfg.autoFcEnabled;
    autoFcTempInput.value = String(cfg.autoFcTempC);
    autoDropToggle.input.checked = cfg.autoDropEnabled;
    autoDropReqFcToggle.input.checked = cfg.autoDropRequireFc;
    autoDropMinSecInput.value = String(cfg.autoDropMinSec);
    autoDropDropInput.value = String(cfg.autoDropDropC);
    autoDropWinInput.value = String(cfg.autoDropWindowSec);
    autoDropLookbackInput.value = String(cfg.autoDropPeakLookbackSec);
    autoEndDelayInput.value = String(cfg.autoEndDelaySec);

    syncEtFieldHint();
  }

  function showError(msg: string | null): void {
    if (!msg) {
      errorBanner.textContent = '';
      errorBanner.classList.add('hidden');
      return;
    }
    errorBanner.textContent = msg;
    errorBanner.classList.remove('hidden');
  }

  presetSelect.addEventListener('change', () => {
    const id = presetSelect.value as PresetId;
    if (id !== 'custom') {
      const next = getPresetConfig(id, {
        ...(activeSnapshot ?? getPresetConfig('generic-modbus-pid')),
        targetDtrPct: Number(targetDtrInput.value) || 18,
        rorWindowSec: Number(rorWindowSelect.value) === 60 ? 60 : 30,
        audioAlertEnabled: audioToggle.input.checked,
        modulatorPresets: {
          gas: parseModulatorPresetString(
            modGasInput.value,
            DEFAULT_MODULATOR_PRESETS.gas,
          ),
          airflow: parseModulatorPresetString(
            modAirInput.value,
            DEFAULT_MODULATOR_PRESETS.airflow,
          ),
          drum: parseModulatorPresetString(
            modDrumInput.value,
            DEFAULT_MODULATOR_PRESETS.drum,
          ),
        },
        ...readAutoFieldsFromInputs(),
      });
      applyToInputs(next);
    }
    showError(null);
  });

  const markCustomFields: HTMLElement[] = [
    baudSelect,
    paritySelect,
    stopBitsSelect,
    fcSelect,
    btSlaveInput,
    btRegInput,
    etSlaveInput,
    etRegInput,
    dividerSelect,
    signedSelect,
    pollInput,
    timeoutInput,
    turnaroundInput,
  ];
  for (const el of markCustomFields) {
    el.addEventListener('change', () => {
      presetSelect.value = 'custom';
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    showError(null);

    const btSlaveId = parseStrictInt(btSlaveInput.value, 1, 247);
    const btRegister = parseStrictInt(btRegInput.value, 0, 65535);
    const etSlaveRaw = etSlaveInput.value.trim();
    const parsedEtSlave = parseStrictInt(etSlaveRaw, 1, 247);
    const etRegRaw = etRegInput.value.trim();
    const parsedEtReg = parseStrictInt(etRegRaw, 0, 65535);
    const etEnabled = etToggle.input.checked;
    const pollIntervalMs = Number(pollInput.value);
    const timeoutMs = Number(timeoutInput.value);
    const turnaroundDelayMs = Number(turnaroundInput.value);
    const targetDtrPct = Number(targetDtrInput.value);
    const auto = readAutoFieldsFromInputs();

    if (btSlaveId === null) {
      showError('Slave ID BT harus berupa bilangan bulat 1–247.');
      return;
    }

    let etSlaveId: number;
    if (etEnabled) {
      if (etSlaveRaw === '') {
        etSlaveId = btSlaveId;
      } else if (parsedEtSlave === null) {
        showError(
          'Slave ID ET harus berupa bilangan bulat 1–247 (atau kosongkan untuk mengikuti Slave ID BT).',
        );
        return;
      } else {
        etSlaveId = parsedEtSlave;
      }
    } else {
      // Safeguard #1: preserve a valid saved etSlaveId even while ET toggle is OFF
      etSlaveId = parsedEtSlave ?? btSlaveId;
    }

    if (btRegister === null) {
      showError('Alamat register BT harus bilangan bulat 0–65535.');
      return;
    }

    let etRegister: number;
    if (etEnabled) {
      if (parsedEtReg === null) {
        showError('Alamat register ET harus bilangan bulat 0–65535.');
        return;
      }
      etRegister = parsedEtReg;
    } else {
      etRegister =
        parsedEtReg ??
        (etRegRaw === '' ? (activeSnapshot?.etRegister ?? 1000) : 1000);
    }

    if (!Number.isFinite(targetDtrPct) || targetDtrPct < 5 || targetDtrPct > 40) {
      showError('Target DTR% harus antara 5% hingga 40%.');
      return;
    }

    if (
      !Number.isFinite(auto.autoChargeMinPreheatC) ||
      auto.autoChargeMinPreheatC < 80 ||
      auto.autoChargeMinPreheatC > 250
    ) {
      showError('Min Preheat Auto-Charge harus antara 80–250 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoChargeDropC) ||
      auto.autoChargeDropC < 2 ||
      auto.autoChargeDropC > 15
    ) {
      showError('Drop Auto-Charge harus antara 2–15 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoChargeWindowSec) ||
      auto.autoChargeWindowSec < 2 ||
      auto.autoChargeWindowSec > 10
    ) {
      showError('Jendela Auto-Charge harus antara 2–10 detik.');
      return;
    }

    if (
      !Number.isFinite(auto.autoDryEndTempC) ||
      auto.autoDryEndTempC < 120 ||
      auto.autoDryEndTempC > 180
    ) {
      showError('Suhu Auto-Dry End harus antara 120–180 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoFcReminderTempC) ||
      auto.autoFcReminderTempC < 170 ||
      auto.autoFcReminderTempC > 215
    ) {
      showError('Suhu Pengingat FC harus antara 170–215 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoFcTempC) ||
      auto.autoFcTempC < 175 ||
      auto.autoFcTempC > 220
    ) {
      showError('Suhu Auto FC harus antara 175–220 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoDropMinSec) ||
      auto.autoDropMinSec < 60 ||
      auto.autoDropMinSec > 900
    ) {
      showError('Min Durasi Auto-Drop harus antara 60–900 detik.');
      return;
    }

    if (
      !Number.isFinite(auto.autoDropDropC) ||
      auto.autoDropDropC < 2 ||
      auto.autoDropDropC > 20
    ) {
      showError('Drop Auto-Drop harus antara 2–20 °C.');
      return;
    }

    if (
      !Number.isFinite(auto.autoDropWindowSec) ||
      auto.autoDropWindowSec < 1 ||
      auto.autoDropWindowSec > 10
    ) {
      showError('Jendela Auto-Drop harus antara 1–10 detik.');
      return;
    }

    if (
      !Number.isFinite(auto.autoDropPeakLookbackSec) ||
      auto.autoDropPeakLookbackSec < 5 ||
      auto.autoDropPeakLookbackSec > 45
    ) {
      showError('Lookback Puncak Auto-Drop harus antara 5–45 detik.');
      return;
    }

    if (
      !Number.isFinite(auto.autoEndDelaySec) ||
      auto.autoEndDelaySec < 0 ||
      auto.autoEndDelaySec > 300
    ) {
      showError('Auto-End Cooling harus antara 0–300 detik.');
      return;
    }

    if (
      !Number.isFinite(pollIntervalMs) ||
      pollIntervalMs < 250 ||
      pollIntervalMs > 10000
    ) {
      showError('Poll Interval harus antara 250 ms hingga 10000 ms.');
      return;
    }

    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 3000) {
      showError('Timeout harus antara 100 ms hingga 3000 ms.');
      return;
    }

    if (
      !Number.isFinite(turnaroundDelayMs) ||
      turnaroundDelayMs < 20 ||
      turnaroundDelayMs > 1000
    ) {
      showError('Turnaround delay harus antara 20 ms hingga 1000 ms.');
      return;
    }

    const nextConfig = sanitizeConfig({
      presetId: presetSelect.value as PresetId,
      baudRate: Number(baudSelect.value) as BaudRate,
      dataBits: 8,
      parity: paritySelect.value as SerialParity,
      stopBits: Number(stopBitsSelect.value) as SerialStopBits,
      fc: Number(fcSelect.value) as ReadFunctionCode,
      btSlaveId,
      btRegister,
      etSlaveId,
      etRegister,
      divider: Number(dividerSelect.value) as TempDivider,
      pollIntervalMs,
      timeoutMs,
      turnaroundDelayMs,
      signed: signedSelect.value === 'true',
      enableEt: etToggle.input.checked,
      targetDtrPct,
      rorWindowSec: Number(rorWindowSelect.value) === 60 ? 60 : (30 as RorWindowSec),
      audioAlertEnabled: audioToggle.input.checked,
      modulatorPresets: {
        gas: parseModulatorPresetString(
          modGasInput.value,
          DEFAULT_MODULATOR_PRESETS.gas,
        ),
        airflow: parseModulatorPresetString(
          modAirInput.value,
          DEFAULT_MODULATOR_PRESETS.airflow,
        ),
        drum: parseModulatorPresetString(
          modDrumInput.value,
          DEFAULT_MODULATOR_PRESETS.drum,
        ),
      },
      ...auto,
    });

    onSave(nextConfig);
    dialog.close();
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });

  return {
    open(currentConfig: ModbusConfig) {
      activeSnapshot = { ...currentConfig };
      applyToInputs(currentConfig);
      showError(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    },
    close() {
      if (dialog.open) {
        dialog.close();
      }
    },
  };
}
