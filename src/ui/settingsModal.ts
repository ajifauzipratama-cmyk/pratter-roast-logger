import {
  MODBUS_PRESETS,
  getPresetConfig,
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
  input.className = 'h-5 w-5 cursor-pointer accent-amber-500';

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
  title.textContent = 'Pengaturan Modbus & Smart Assist';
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
    'Matikan untuk Pratter Basic single-sensor BT agar polling ET tidak timeout.',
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
    'Umumkan FC Start, 30s & 15s ke drop, target drop, dan beep Crash/Flick.',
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

  const autoDropToggle = createToggleRow(
    'cfg-auto-drop',
    'Auto-Drop (beta)',
    'Drop otomatis jika durasi > 3 menit dan BT anjlok > 5°C dalam ≤ 3 detik.',
  );

  smartBox.append(smartTitle, etToggle.row, smartGrid, audioRowWrap, autoDropToggle.row);

  // === Section B: Preset & Serial Line ===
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

  const btSlaveInput = createNumberInput('cfg-bt-slave', 1, 247);
  const btRegInput = createNumberInput('cfg-bt-reg', 0, 65535);
  const etSlaveInput = createNumberInput('cfg-et-slave', 1, 247);
  const etRegInput = createNumberInput('cfg-et-reg', 0, 65535);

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
  regTitle.textContent = 'Pemetaan Register BT & ET';

  const swapBtn = document.createElement('button');
  swapBtn.type = 'button';
  swapBtn.className =
    'cursor-pointer rounded border border-amber-500/50 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20';
  swapBtn.textContent = 'Tukar BT <-> ET';
  swapBtn.addEventListener('click', () => {
    const tmpSlave = btSlaveInput.value;
    const tmpReg = btRegInput.value;
    btSlaveInput.value = etSlaveInput.value;
    btRegInput.value = etRegInput.value;
    etSlaveInput.value = tmpSlave;
    etRegInput.value = tmpReg;
    presetSelect.value = 'custom';
  });

  regHeader.append(regTitle, swapBtn);

  const regGrid = document.createElement('div');
  regGrid.className = 'grid grid-cols-2 gap-3 sm:grid-cols-4';
  const etSlaveWrap = wrapField('ET Slave ID (1–247)', etSlaveInput);
  const etRegWrap = wrapField('ET Register (0-based)', etRegInput);
  regGrid.append(
    wrapField('BT Slave ID (1–247)', btSlaveInput),
    wrapField('BT Register (0-based)', btRegInput),
    etSlaveWrap,
    etRegWrap,
  );

  function syncEtFieldHint(): void {
    const enabled = etToggle.input.checked;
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

  body.append(
    errorBanner,
    smartBox,
    wrapField('Preset Mesin Modbus', presetSelect),
    serialGrid,
    regBox,
    miscGrid,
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
    autoDropToggle.input.checked = cfg.autoDropEnabled;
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
        ...(activeSnapshot ?? getPresetConfig('pratter-basic-autonics')),
        targetDtrPct: Number(targetDtrInput.value) || 18,
        rorWindowSec: Number(rorWindowSelect.value) === 60 ? 60 : 30,
        audioAlertEnabled: audioToggle.input.checked,
        autoDropEnabled: autoDropToggle.input.checked,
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

    const btSlaveId = Number(btSlaveInput.value);
    const btRegister = Number(btRegInput.value);
    const etSlaveId = Number(etSlaveInput.value);
    const etRegister = Number(etRegInput.value);
    const pollIntervalMs = Number(pollInput.value);
    const timeoutMs = Number(timeoutInput.value);
    const turnaroundDelayMs = Number(turnaroundInput.value);
    const targetDtrPct = Number(targetDtrInput.value);

    if (
      !Number.isInteger(btSlaveId) ||
      btSlaveId < 1 ||
      btSlaveId > 247 ||
      !Number.isInteger(etSlaveId) ||
      etSlaveId < 1 ||
      etSlaveId > 247
    ) {
      showError('Slave ID BT dan ET harus berupa bilangan bulat 1–247.');
      return;
    }

    if (
      !Number.isInteger(btRegister) ||
      btRegister < 0 ||
      btRegister > 65535 ||
      !Number.isInteger(etRegister) ||
      etRegister < 0 ||
      etRegister > 65535
    ) {
      showError('Alamat register BT dan ET harus bilangan bulat 0–65535.');
      return;
    }

    if (!Number.isFinite(targetDtrPct) || targetDtrPct < 5 || targetDtrPct > 40) {
      showError('Target DTR% harus antara 5% hingga 40%.');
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
      autoDropEnabled: autoDropToggle.input.checked,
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
