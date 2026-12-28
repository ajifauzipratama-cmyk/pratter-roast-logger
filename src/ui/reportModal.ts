import {
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
} from 'chart.js';
import {
  calculatePhaseAvgRor,
  calculatePhaseDurations,
  calculateWeightLossPct,
} from '../core/batchMath.ts';
import {
  ROAST_LEVEL_OPTIONS,
  type BatchMetadata,
  type BatchRecord,
  type RoastLevel,
} from '../core/batchTypes.ts';
import type { PngReportTheme } from '../core/exporter.ts';
import { formatMmSs } from '../core/exportFormatters.ts';

Chart.register(LineController, LineElement, PointElement, LinearScale, Legend);

const PNG_THEME_STORAGE_KEY = 'pratter-roast-logger.png-theme.v1';

function loadPngTheme(): PngReportTheme {
  try {
    const saved = window.localStorage.getItem(PNG_THEME_STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function savePngTheme(theme: PngReportTheme): void {
  try {
    window.localStorage.setItem(PNG_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors safely.
  }
}

export interface ReportModalHandlers {
  onSaveMetadata: (batch: BatchRecord) => Promise<void>;
  onExportCsv: (batch: BatchRecord) => Promise<void>;
  onExportJson: (batch: BatchRecord) => Promise<void>;
  onExportPng: (batch: BatchRecord, theme: PngReportTheme) => Promise<void>;
  onDeleteBatch: (id: string) => Promise<void>;
  onSetReference: (batch: BatchRecord) => void;
  onClearReference: () => void;
}

export interface ReportModalController {
  open: (
    batch: BatchRecord,
    options?: { fromHistory?: boolean; isActiveReference?: boolean },
  ) => void;
  setActiveReferenceId: (id: string | null) => void;
  close: () => void;
}

function createFieldLabel(text: string, htmlFor: string): HTMLLabelElement {
  const label = document.createElement('label');
  label.htmlFor = htmlFor;
  label.className = 'mb-1 block text-xs font-medium text-zinc-300';
  label.textContent = text;
  return label;
}

function createTextInput(id: string, placeholder = ''): HTMLInputElement {
  const input = document.createElement('input');
  input.id = id;
  input.type = 'text';
  input.placeholder = placeholder;
  input.className =
    'w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  return input;
}

function createNumInput(id: string, placeholder = ''): HTMLInputElement {
  const input = document.createElement('input');
  input.id = id;
  input.type = 'number';
  input.min = '0';
  input.step = '0.1';
  input.inputMode = 'decimal';
  input.placeholder = placeholder;
  input.className =
    'font-mono-tech w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  return input;
}

function wrapField(label: string, el: HTMLElement): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.append(createFieldLabel(label, el.id), el);
  return wrap;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 10) / 10 : null;
}

export function createReportModal(
  handlers: ReportModalHandlers,
): ReportModalController {
  const dialog = document.createElement('dialog');
  dialog.className = 'industrial-dialog';
  dialog.style.width = 'min(95vw, 62rem)';
  dialog.style.backgroundColor = '#14171d';
  dialog.style.color = '#f4f4f5';
  dialog.setAttribute('aria-labelledby', 'report-modal-title');

  let activeBatch: BatchRecord | null = null;
  let openedFromHistory = false;
  let activeReferenceId: string | null = null;
  let previewChart: Chart | null = null;
  let selectedRating: number | null = null;
  let selectedPngTheme: PngReportTheme = loadPngTheme();

  function destroyPreviewChart(): void {
    if (previewChart) {
      previewChart.destroy();
      previewChart = null;
    }
  }

  // Header
  const header = document.createElement('div');
  header.className =
    'flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-5 py-3.5';

  const titleWrap = document.createElement('div');
  const titleRow = document.createElement('div');
  titleRow.className = 'flex items-center gap-2';
  const title = document.createElement('h2');
  title.id = 'report-modal-title';
  title.className = 'text-base font-bold text-zinc-100';
  title.textContent = 'Laporan Pasca-Roast';
  const refBadge = document.createElement('span');
  refBadge.className =
    'font-mono-tech hidden rounded border border-sky-400/70 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-300';
  refBadge.textContent = 'REF AKTIF';
  titleRow.append(title, refBadge);
  const subtitle = document.createElement('p');
  subtitle.className = 'font-mono-tech text-xs text-zinc-400';
  titleWrap.append(titleRow, subtitle);

  const closeTopBtn = document.createElement('button');
  closeTopBtn.type = 'button';
  closeTopBtn.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-500 hover:text-white';
  closeTopBtn.textContent = 'Tutup';
  closeTopBtn.addEventListener('click', () => dialog.close());
  header.append(titleWrap, closeTopBtn);

  // Body 2-column responsive layout
  const body = document.createElement('div');
  body.className = 'grid grid-cols-1 gap-4 p-5 lg:grid-cols-12';

  // Left Column: metrics + mini chart + events/notes
  const leftCol = document.createElement('div');
  leftCol.className = 'flex flex-col gap-3 lg:col-span-6';

  const metricsGrid = document.createElement('div');
  metricsGrid.className = 'grid grid-cols-2 gap-2 sm:grid-cols-4';
  const metricEls: Record<string, HTMLDivElement> = {};
  for (const item of [
    { key: 'dur', label: 'DURASI', color: 'text-zinc-100' },
    { key: 'drop', label: 'DROP', color: 'text-emerald-300' },
    { key: 'dtr', label: 'DTR%', color: 'text-amber-300' },
    { key: 'dryMid', label: 'DRY / MID', color: 'text-sky-300' },
  ]) {
    const box = document.createElement('div');
    box.className = 'rounded border border-zinc-800 bg-[#0d1117] px-2.5 py-2';
    const lbl = document.createElement('div');
    lbl.className = 'text-[10px] font-semibold tracking-wider text-zinc-400';
    lbl.textContent = item.label;
    const val = document.createElement('div');
    val.className = `font-mono-tech mt-0.5 text-sm font-bold ${item.color}`;
    val.textContent = '--';
    metricEls[item.key] = val;
    box.append(lbl, val);
    metricsGrid.append(box);
  }

  const deltaWrap = document.createElement('div');
  deltaWrap.className = 'rounded border border-zinc-800 bg-[#0d1117] px-3 py-2 space-y-1.5';
  const deltaTitle = document.createElement('div');
  deltaTitle.className = 'text-[10px] font-semibold uppercase tracking-wider text-zinc-400';
  deltaTitle.textContent = 'Durasi Fase (Delta)';
  const deltaGrid = document.createElement('div');
  deltaGrid.className = 'font-mono-tech grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs';
  const deltaEls: Record<'chgToTp' | 'tpToDe' | 'mid' | 'dev', HTMLDivElement> = {} as Record<
    'chgToTp' | 'tpToDe' | 'mid' | 'dev',
    HTMLDivElement
  >;
  for (const item of [
    { key: 'chgToTp' as const, label: 'CHG→TP', color: 'text-sky-300' },
    { key: 'tpToDe' as const, label: 'TP→DE', color: 'text-emerald-300' },
    { key: 'mid' as const, label: 'DE→FC', color: 'text-amber-300' },
    { key: 'dev' as const, label: 'FC→DROP', color: 'text-orange-300' },
  ]) {
    const cell = document.createElement('div');
    const lbl = document.createElement('div');
    lbl.className = 'text-[10px] text-zinc-400';
    lbl.textContent = item.label;
    const val = document.createElement('div');
    val.className = `text-sm font-bold ${item.color}`;
    val.textContent = '--';
    deltaEls[item.key] = val;
    cell.append(lbl, val);
    deltaGrid.append(cell);
  }
  deltaWrap.append(deltaTitle, deltaGrid);

  const avgRorRow = document.createElement('div');
  avgRorRow.className =
    'font-mono-tech flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-800 bg-[#0d1117] px-3 py-1.5 text-[11px]';
  const avgRorTitle = document.createElement('span');
  avgRorTitle.className = 'font-semibold uppercase tracking-wider text-zinc-400';
  avgRorTitle.textContent = 'Avg RoR (°C/m)';
  const avgRorValues = document.createElement('span');
  avgRorValues.className = 'text-amber-300 font-semibold';
  avgRorValues.textContent = 'DRY -- · MID -- · DEV --';
  avgRorRow.append(avgRorTitle, avgRorValues);

  const extraInfoBox = document.createElement('div');
  extraInfoBox.className =
    'font-mono-tech hidden flex-col gap-1 rounded border border-zinc-800 bg-[#0d1117] px-3 py-2 text-[11px]';
  const refInfoLine = document.createElement('div');
  refInfoLine.className = 'hidden text-sky-300';
  const bbpInfoLine = document.createElement('div');
  bbpInfoLine.className = 'hidden text-cyan-300';
  extraInfoBox.append(refInfoLine, bbpInfoLine);

  const chartWrap = document.createElement('div');
  chartWrap.className =
    'relative h-52 w-full rounded-md border border-zinc-800 bg-[#0b0d10] p-2';
  const chartCanvas = document.createElement('canvas');
  chartWrap.append(chartCanvas);

  const eventsBox = document.createElement('div');
  eventsBox.className =
    'rounded-md border border-zinc-800 bg-[#0d1117] p-3 space-y-2';
  const eventsTitle = document.createElement('div');
  eventsTitle.className =
    'text-[11px] font-semibold uppercase tracking-wider text-zinc-400';
  eventsTitle.textContent = 'Event & Catatan Sesi';
  const eventsList = document.createElement('div');
  eventsList.className = 'font-mono-tech max-h-36 space-y-1 overflow-y-auto text-xs';
  eventsBox.append(eventsTitle, eventsList);

  const modChipsBox = document.createElement('div');
  modChipsBox.className =
    'hidden rounded-md border border-zinc-800 bg-[#0d1117] px-3 py-2 space-y-1.5';
  const modChipsTitle = document.createElement('div');
  modChipsTitle.className =
    'text-[10px] font-semibold uppercase tracking-wider text-zinc-400';
  modChipsTitle.textContent = 'Log Modulator (Gas / Airflow / Drum)';
  const modChipsList = document.createElement('div');
  modChipsList.className = 'font-mono-tech flex flex-wrap gap-1.5 text-[11px]';
  modChipsBox.append(modChipsTitle, modChipsList);

  leftCol.append(
    metricsGrid,
    deltaWrap,
    avgRorRow,
    extraInfoBox,
    chartWrap,
    eventsBox,
    modChipsBox,
  );

  // Right Column: Metadata form + live weight loss
  const form = document.createElement('form');
  form.className = 'flex flex-col gap-3 lg:col-span-6';
  form.noValidate = true;

  const batchCodeInput = createTextInput('rep-code', 'YYYYMMDD-01');
  batchCodeInput.classList.add('font-mono-tech');
  const beanNameInput = createTextInput('rep-bean', 'Mis. Arabika Gayo / Ethiopia');
  const originInput = createTextInput('rep-origin', 'Mis. Washed / Natural');
  const machineInput = createTextInput('rep-machine', 'Profil mesin');
  const greenInput = createNumInput('rep-green', '1000');
  const roastedInput = createNumInput('rep-roasted', '855');

  const weightRow = document.createElement('div');
  weightRow.className = 'grid grid-cols-3 gap-2';
  const lossBox = document.createElement('div');
  lossBox.className =
    'flex flex-col justify-end rounded-md border border-zinc-800 bg-[#0d1117] px-2.5 py-2';
  const lossLbl = document.createElement('span');
  lossLbl.className = 'text-[10px] font-semibold uppercase tracking-wider text-zinc-400';
  lossLbl.textContent = 'Susut %';
  const lossVal = document.createElement('span');
  lossVal.className = 'font-mono-tech text-sm font-bold text-zinc-300';
  lossVal.textContent = '--%';
  lossBox.append(lossLbl, lossVal);
  weightRow.append(
    wrapField('Green (g)', greenInput),
    wrapField('Roasted (g)', roastedInput),
    lossBox,
  );

  const weightWarn = document.createElement('p');
  weightWarn.className =
    'hidden rounded border border-amber-500/50 bg-amber-950/40 px-2.5 py-1.5 text-[11px] text-amber-200';
  weightWarn.textContent =
    'Berat roasted melebihi berat green. Periksa kembali angka timbangan.';

  function updateWeightLossPreview(): void {
    const g = parseOptionalNumber(greenInput.value);
    const r = parseOptionalNumber(roastedInput.value);
    if (g !== null && r !== null && r > g) {
      lossVal.textContent = '--%';
      lossVal.className = 'font-mono-tech text-sm font-bold text-amber-300';
      weightWarn.classList.remove('hidden');
      return;
    }
    weightWarn.classList.add('hidden');
    const loss = calculateWeightLossPct(g, r);
    lossVal.textContent = loss !== null ? `${loss.toFixed(1)}%` : '--%';
    lossVal.className =
      loss !== null
        ? 'font-mono-tech text-sm font-bold text-emerald-300'
        : 'font-mono-tech text-sm font-bold text-zinc-400';
  }
  greenInput.addEventListener('input', updateWeightLossPreview);
  roastedInput.addEventListener('input', updateWeightLossPreview);

  const roastLevelSelect = document.createElement('select');
  roastLevelSelect.id = 'rep-level';
  roastLevelSelect.className =
    'w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  for (const level of ROAST_LEVEL_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = level;
    opt.textContent = level || '— Pilih level —';
    roastLevelSelect.append(opt);
  }

  // Rating 1-5 pill selector
  const ratingWrap = document.createElement('div');
  const ratingLabel = document.createElement('div');
  ratingLabel.className = 'mb-1 text-xs font-medium text-zinc-300';
  ratingLabel.textContent = 'Rating (opsional)';
  const ratingRow = document.createElement('div');
  ratingRow.className = 'flex items-center gap-1.5';
  const ratingBtns: HTMLButtonElement[] = [];

  function syncRatingButtons(): void {
    ratingBtns.forEach((btn, idx) => {
      const val = idx + 1;
      const active = selectedRating === val;
      btn.className = active
        ? 'font-mono-tech cursor-pointer rounded border border-amber-400 bg-amber-500 px-3 py-1.5 text-xs font-bold text-zinc-950'
        : 'font-mono-tech cursor-pointer rounded border border-zinc-700 bg-[#0d1117] px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-amber-500/60';
    });
  }

  for (let i = 1; i <= 5; i += 1) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `★ ${i}`;
    btn.addEventListener('click', () => {
      selectedRating = selectedRating === i ? null : i;
      syncRatingButtons();
    });
    ratingBtns.push(btn);
    ratingRow.append(btn);
  }
  ratingWrap.append(ratingLabel, ratingRow);

  const cuppingInput = document.createElement('textarea');
  cuppingInput.id = 'rep-cupping';
  cuppingInput.rows = 3;
  cuppingInput.placeholder = 'Catatan rasa, aroma, koreksi untuk batch berikutnya...';
  cuppingInput.className =
    'w-full rounded-md border border-zinc-700 bg-[#0d1117] px-2.5 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';

  const statusMsg = document.createElement('div');
  statusMsg.className = 'hidden rounded px-2.5 py-1.5 text-xs font-medium';
  statusMsg.setAttribute('aria-live', 'polite');

  function showStatus(text: string, tone: 'ok' | 'info' | 'err' = 'ok'): void {
    statusMsg.textContent = text;
    statusMsg.className =
      tone === 'err'
        ? 'rounded border border-red-500/50 bg-red-950/60 px-2.5 py-1.5 text-xs font-medium text-red-200'
        : tone === 'info'
          ? 'rounded border border-sky-500/50 bg-sky-950/60 px-2.5 py-1.5 text-xs font-medium text-sky-200'
          : 'rounded border border-emerald-500/50 bg-emerald-950/60 px-2.5 py-1.5 text-xs font-medium text-emerald-200';
  }

  const row1 = document.createElement('div');
  row1.className = 'grid grid-cols-1 gap-2 sm:grid-cols-2';
  row1.append(
    wrapField('Kode Batch', batchCodeInput),
    wrapField('Nama Bean', beanNameInput),
  );

  const row2 = document.createElement('div');
  row2.className = 'grid grid-cols-1 gap-2 sm:grid-cols-2';
  row2.append(
    wrapField('Origin / Proses', originInput),
    wrapField('Profil Mesin', machineInput),
  );

  const row3 = document.createElement('div');
  row3.className = 'grid grid-cols-1 gap-2 sm:grid-cols-2';
  row3.append(wrapField('Roast Level', roastLevelSelect), ratingWrap);

  form.append(
    row1,
    row2,
    weightRow,
    weightWarn,
    row3,
    wrapField('Catatan / Cupping Notes', cuppingInput),
    statusMsg,
  );

  body.append(leftCol, form);

  // Footer actions
  const footer = document.createElement('div');
  footer.className =
    'flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 px-5 py-3.5';

  const exportGroup = document.createElement('div');
  exportGroup.className = 'flex flex-wrap items-center gap-2';

  const csvBtn = document.createElement('button');
  csvBtn.type = 'button';
  csvBtn.className =
    'cursor-pointer rounded-md border border-zinc-600 bg-[#1a2029] px-3 py-2 text-xs font-bold text-zinc-100 hover:border-sky-500/60 hover:text-sky-300';
  csvBtn.textContent = 'Ekspor CSV';

  const jsonBtn = document.createElement('button');
  jsonBtn.type = 'button';
  jsonBtn.className =
    'cursor-pointer rounded-md border border-zinc-600 bg-[#1a2029] px-3 py-2 text-xs font-bold text-zinc-100 hover:border-amber-500/60 hover:text-amber-300';
  jsonBtn.textContent = 'Ekspor JSON';

  const pngBtn = document.createElement('button');
  pngBtn.type = 'button';
  pngBtn.className =
    'cursor-pointer rounded-md border border-zinc-600 bg-[#1a2029] px-3 py-2 text-xs font-bold text-zinc-100 hover:border-emerald-500/60 hover:text-emerald-300';
  pngBtn.textContent = 'Ekspor PNG';

  const pngThemeGroup = document.createElement('div');
  pngThemeGroup.className =
    'inline-flex items-center overflow-hidden rounded-md border border-zinc-700 bg-[#0d1117] text-[11px] font-semibold';
  const pngThemePrefix = document.createElement('span');
  pngThemePrefix.className = 'px-2 py-1.5 text-zinc-400';
  pngThemePrefix.textContent = 'PNG:';

  const pngLightBtn = document.createElement('button');
  pngLightBtn.type = 'button';
  pngLightBtn.textContent = 'Terang';
  const pngDarkBtn = document.createElement('button');
  pngDarkBtn.type = 'button';
  pngDarkBtn.textContent = 'Gelap';

  function syncPngThemeButtons(): void {
    const isLight = selectedPngTheme === 'light';
    pngLightBtn.className = isLight
      ? 'cursor-pointer bg-zinc-100 px-2.5 py-1.5 font-bold text-zinc-950'
      : 'cursor-pointer px-2.5 py-1.5 text-zinc-400 hover:text-zinc-200';
    pngDarkBtn.className = !isLight
      ? 'cursor-pointer bg-amber-500 px-2.5 py-1.5 font-bold text-zinc-950'
      : 'cursor-pointer px-2.5 py-1.5 text-zinc-400 hover:text-zinc-200';
  }
  pngLightBtn.addEventListener('click', () => {
    selectedPngTheme = 'light';
    savePngTheme('light');
    syncPngThemeButtons();
  });
  pngDarkBtn.addEventListener('click', () => {
    selectedPngTheme = 'dark';
    savePngTheme('dark');
    syncPngThemeButtons();
  });
  syncPngThemeButtons();
  pngThemeGroup.append(pngThemePrefix, pngLightBtn, pngDarkBtn);

  const refActionBtn = document.createElement('button');
  refActionBtn.type = 'button';
  refActionBtn.className =
    'cursor-pointer rounded-md border border-sky-500/60 bg-sky-500/15 px-3 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/25';
  refActionBtn.textContent = 'Jadikan Referensi';

  function syncReferenceUi(): void {
    const isRef =
      activeBatch !== null &&
      activeReferenceId !== null &&
      activeBatch.id === activeReferenceId;
    refBadge.classList.toggle('hidden', !isRef);
    if (isRef) {
      refActionBtn.textContent = 'Lepas Referensi';
      refActionBtn.className =
        'cursor-pointer rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-200 hover:border-red-500/60 hover:text-red-300';
    } else {
      refActionBtn.textContent = 'Jadikan Referensi';
      refActionBtn.className =
        'cursor-pointer rounded-md border border-sky-500/60 bg-sky-500/15 px-3 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/25';
    }
  }

  refActionBtn.addEventListener('click', () => {
    if (!activeBatch) return;
    const isRef =
      activeReferenceId !== null && activeBatch.id === activeReferenceId;
    if (isRef) {
      handlers.onClearReference();
      showStatus('Referensi aktif dilepas.', 'info');
    } else {
      const updated = buildUpdatedRecord() ?? activeBatch;
      handlers.onSetReference(updated);
      showStatus('Batch ini dijadikan kurva referensi aktif.', 'ok');
    }
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className =
    'hidden cursor-pointer rounded-md border border-red-500/60 bg-red-950/60 px-3 py-2 text-xs font-bold text-red-200 hover:bg-red-900/70';
  deleteBtn.textContent = 'Hapus Batch';

  exportGroup.append(csvBtn, jsonBtn, pngBtn, pngThemeGroup, refActionBtn, deleteBtn);

  const actionGroup = document.createElement('div');
  actionGroup.className = 'flex items-center gap-2';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className =
    'cursor-pointer rounded-md bg-amber-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-400';
  saveBtn.textContent = 'Simpan Perubahan';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className =
    'cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-500';
  closeBtn.textContent = 'Tutup';
  closeBtn.addEventListener('click', () => dialog.close());

  actionGroup.append(saveBtn, closeBtn);
  footer.append(exportGroup, actionGroup);

  dialog.append(header, body, footer);
  document.body.append(dialog);

  // Confirm delete dialog
  const confirmDelDialog = document.createElement('dialog');
  confirmDelDialog.className = 'industrial-dialog';
  confirmDelDialog.style.width = 'min(92vw, 24rem)';
  confirmDelDialog.style.backgroundColor = '#14171d';
  confirmDelDialog.style.color = '#f4f4f5';
  const delBody = document.createElement('div');
  delBody.className = 'space-y-4 p-5';
  const delTitle = document.createElement('h3');
  delTitle.className = 'text-base font-bold text-zinc-100';
  delTitle.textContent = 'Hapus Batch Ini?';
  const delDesc = document.createElement('p');
  delDesc.className = 'text-sm text-zinc-300';
  delDesc.textContent =
    'Data kurva dan metadata batch ini akan dihapus permanen dari penyimpanan lokal perangkat.';
  const delActions = document.createElement('div');
  delActions.className = 'flex justify-end gap-2';
  const delCancel = document.createElement('button');
  delCancel.type = 'button';
  delCancel.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-200';
  delCancel.textContent = 'Batal';
  delCancel.addEventListener('click', () => confirmDelDialog.close());
  const delOk = document.createElement('button');
  delOk.type = 'button';
  delOk.className =
    'cursor-pointer rounded bg-red-500 px-3.5 py-1.5 text-xs font-bold text-zinc-950 hover:bg-red-400';
  delOk.textContent = 'Ya, Hapus';
  delOk.addEventListener('click', () => {
    confirmDelDialog.close();
    if (!activeBatch) return;
    void handlers
      .onDeleteBatch(activeBatch.id)
      .then(() => dialog.close())
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        showStatus(`Gagal menghapus batch: ${msg}`, 'err');
      });
  });
  delActions.append(delCancel, delOk);
  delBody.append(delTitle, delDesc, delActions);
  confirmDelDialog.append(delBody);
  document.body.append(confirmDelDialog);

  function buildUpdatedRecord(): BatchRecord | null {
    if (!activeBatch) return null;
    const greenWeightG = parseOptionalNumber(greenInput.value);
    const roastedWeightG = parseOptionalNumber(roastedInput.value);
    const meta: BatchMetadata = {
      batchCode: batchCodeInput.value.trim() || activeBatch.meta.batchCode,
      beanName: beanNameInput.value.trim(),
      originProcess: originInput.value.trim(),
      machineProfile: machineInput.value.trim(),
      greenWeightG,
      roastedWeightG,
      weightLossPct: calculateWeightLossPct(greenWeightG, roastedWeightG),
      roastLevel: roastLevelSelect.value as RoastLevel,
      rating: selectedRating,
      cuppingNotes: cuppingInput.value.trim(),
    };
    const updated: BatchRecord = {
      ...activeBatch,
      updatedAtIso: new Date().toISOString(),
      meta,
    };
    activeBatch = updated;
    return updated;
  }

  saveBtn.addEventListener('click', () => {
    const updated = buildUpdatedRecord();
    if (!updated) return;
    saveBtn.disabled = true;
    void handlers
      .onSaveMetadata(updated)
      .then(() => {
        showStatus('Metadata batch berhasil disimpan.', 'ok');
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        showStatus(`Gagal menyimpan: ${msg}`, 'err');
      })
      .finally(() => {
        saveBtn.disabled = false;
      });
  });

  function wireExportButton(
    btn: HTMLButtonElement,
    action: (batch: BatchRecord) => Promise<void>,
  ): void {
    btn.addEventListener('click', () => {
      const updated = buildUpdatedRecord();
      if (!updated) return;
      btn.disabled = true;
      void handlers
        .onSaveMetadata(updated)
        .then(() => action(updated))
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          showStatus(`Ekspor gagal: ${msg}`, 'err');
        })
        .finally(() => {
          btn.disabled = false;
        });
    });
  }

  wireExportButton(csvBtn, handlers.onExportCsv);
  wireExportButton(jsonBtn, handlers.onExportJson);
  wireExportButton(pngBtn, (batch) =>
    handlers.onExportPng(batch, selectedPngTheme),
  );

  deleteBtn.addEventListener('click', () => {
    if (!activeBatch || !openedFromHistory) return;
    if (!confirmDelDialog.open) {
      confirmDelDialog.showModal();
    }
  });

  // Always destroy preview Chart.js instance when modal closes to prevent memory leaks.
  dialog.addEventListener('close', () => {
    destroyPreviewChart();
  });

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) {
      dialog.close();
    }
  });

  function renderMiniChart(batch: BatchRecord): void {
    destroyPreviewChart();
    const enableEt = batch.summary.enableEt;
    const btData: Array<{ x: number; y: number | null }> = [];
    const rorData: Array<{ x: number; y: number | null }> = [];
    const etData: Array<{ x: number; y: number | null }> = [];

    let prevPt: (typeof batch.points)[number] | null = null;
    for (const pt of batch.points) {
      const isGap =
        Boolean(pt.gapBefore) || (prevPt !== null && pt.timeSec - prevPt.timeSec > 3.5);
      if (isGap && prevPt !== null) {
        const gapX = (prevPt.timeSec + 0.05) / 60;
        btData.push({ x: gapX, y: null });
        rorData.push({ x: gapX, y: null });
        if (enableEt) {
          etData.push({ x: gapX, y: null });
        }
      }
      const min = pt.timeSec / 60;
      btData.push({ x: min, y: pt.bt });
      if (pt.ror !== null && pt.ror >= 0) {
        rorData.push({ x: min, y: pt.ror });
      }
      if (enableEt && pt.et !== null) {
        etData.push({ x: min, y: pt.et });
      }
      prevPt = pt;
    }

    let maxTemp = 240;
    for (const pt of batch.points) {
      if (pt.bt > maxTemp) maxTemp = pt.bt;
      if (enableEt && pt.et !== null && pt.et > maxTemp) maxTemp = pt.et;
    }

    previewChart = new Chart(chartCanvas, {
      type: 'line',
      data: {
        datasets: [
          {
            label: 'BT',
            data: btData,
            yAxisID: 'y',
            borderColor: '#38BDF8',
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.2,
            spanGaps: false,
            parsing: false,
          },
          {
            label: 'RoR',
            data: rorData,
            yAxisID: 'yRor',
            borderColor: '#F59E0B',
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.25,
            spanGaps: false,
            parsing: false,
          },
          {
            label: 'ET',
            data: etData,
            yAxisID: 'y',
            borderColor: '#F87171',
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.2,
            spanGaps: false,
            hidden: !enableEt,
            parsing: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'start',
            labels: {
              color: '#d4d4d8',
              boxWidth: 10,
              boxHeight: 2,
              font: { size: 10 },
              filter: (item) => !(item.datasetIndex === 2 && !enableEt),
            },
          },
        },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            grid: { color: 'rgba(148, 163, 184, 0.14)' },
            ticks: { color: '#a1a1aa', font: { size: 10 } },
          },
          y: {
            type: 'linear',
            position: 'left',
            min: 0,
            max: maxTemp > 245 ? 300 : 250,
            grid: { color: 'rgba(148, 163, 184, 0.14)' },
            ticks: { color: '#a1a1aa', font: { size: 10 } },
          },
          yRor: {
            type: 'linear',
            position: 'right',
            min: 0,
            max: 35,
            grid: { drawOnChartArea: false },
            ticks: { color: '#fbbf24', font: { size: 10 } },
          },
        },
      },
    });
  }

  return {
    open(
      batch: BatchRecord,
      options?: { fromHistory?: boolean; isActiveReference?: boolean },
    ) {
      destroyPreviewChart();
      activeBatch = JSON.parse(JSON.stringify(batch)) as BatchRecord;
      openedFromHistory = Boolean(options?.fromHistory);
      if (options?.isActiveReference !== undefined) {
        activeReferenceId = options.isActiveReference ? batch.id : null;
      }
      deleteBtn.classList.toggle('hidden', !openedFromHistory);
      statusMsg.classList.add('hidden');
      syncReferenceUi();

      const dateStr = new Date(batch.createdAtIso).toLocaleString('id-ID', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      subtitle.textContent = `${batch.meta.batchCode} · ${dateStr} · ${batch.sourceMode}`;

      const dropEv = batch.summary.events.find((e) => e.type === 'DROP');
      metricEls.dur.textContent = formatMmSs(batch.summary.durationSec);
      metricEls.drop.textContent = dropEv ? `${dropEv.bt.toFixed(1)} °C` : '--';
      metricEls.dtr.textContent =
        batch.summary.phases.devPct !== null
          ? `${batch.summary.phases.devPct.toFixed(1)}%`
          : '--%';
      metricEls.dryMid.textContent = `${
        batch.summary.phases.dryPct !== null
          ? `${batch.summary.phases.dryPct.toFixed(0)}%`
          : '--'
      } / ${
        batch.summary.phases.midPct !== null
          ? `${batch.summary.phases.midPct.toFixed(0)}%`
          : '--'
      }`;

      const durations = calculatePhaseDurations(batch.summary);
      const fmtDelta = (sec: number | null) => {
        if (sec === null) return '--';
        const safe = Math.max(0, Math.round(sec));
        return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
      };
      deltaEls.chgToTp.textContent = fmtDelta(durations.chgToTpSec);
      deltaEls.tpToDe.textContent = fmtDelta(durations.tpToDeSec);
      deltaEls.mid.textContent = fmtDelta(durations.midSec);
      deltaEls.dev.textContent = fmtDelta(durations.devSec);

      const avgRor = calculatePhaseAvgRor(batch.summary);
      avgRorValues.textContent = `DRY ${avgRor.dry !== null ? avgRor.dry.toFixed(1) : '--'} · MID ${avgRor.mid !== null ? avgRor.mid.toFixed(1) : '--'} · DEV ${avgRor.dev !== null ? avgRor.dev.toFixed(1) : '--'}`;

      const refLbl = batch.referenceBatchLabel ?? batch.summary.referenceBatchLabel;
      const bbp = batch.bbp ?? batch.summary.bbp;
      if (refLbl) {
        refInfoLine.textContent = `Ref: ${refLbl}`;
        refInfoLine.classList.remove('hidden');
      } else {
        refInfoLine.classList.add('hidden');
      }
      if (bbp) {
        bbpInfoLine.textContent = `BBP ${fmtDelta(bbp.durationSec)} · Min ${
          bbp.minTempC !== null ? `${bbp.minTempC.toFixed(1)}°C` : '--'
        } · Pulih ${fmtDelta(bbp.recoverySec)}`;
        bbpInfoLine.classList.remove('hidden');
      } else {
        bbpInfoLine.classList.add('hidden');
      }
      const hasExtra = Boolean(refLbl || bbp);
      extraInfoBox.classList.toggle('hidden', !hasExtra);
      extraInfoBox.classList.toggle('flex', hasExtra);

      eventsList.replaceChildren();
      for (const ev of batch.summary.events) {
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-2 text-zinc-200';
        const left = document.createElement('span');
        left.textContent = `${ev.label}${ev.source === 'auto' ? '*' : ''}`;
        left.className = 'font-bold text-amber-300';
        const right = document.createElement('span');
        right.textContent = `${formatMmSs(ev.timeSec)} · ${ev.bt.toFixed(1)} °C`;
        row.append(left, right);
        eventsList.append(row);
      }
      for (const note of batch.summary.notes) {
        const row = document.createElement('div');
        row.className = 'text-sky-200';
        row.textContent = `NOTE ${formatMmSs(note.timeSec)}: ${note.text}`;
        eventsList.append(row);
      }

      modChipsList.replaceChildren();
      const mods = Array.isArray(batch.modulators)
        ? [...batch.modulators].sort((a, b) => a.timeSec - b.timeSec)
        : [];
      if (mods.length > 0) {
        const chipMeta = {
          gas: {
            prefix: 'G',
            cls: 'rounded border border-orange-500/40 bg-orange-500/15 px-1.5 py-0.5 text-orange-300',
          },
          airflow: {
            prefix: 'A',
            cls: 'rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-cyan-300',
          },
          drum: {
            prefix: 'D',
            cls: 'rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 text-violet-300',
          },
        } as const;
        for (const m of mods) {
          const meta = chipMeta[m.channel];
          if (!meta) continue;
          const chip = document.createElement('span');
          chip.className = meta.cls;
          const valStr = Number.isInteger(m.value) ? String(m.value) : m.value.toFixed(1);
          chip.textContent = `${formatMmSs(m.timeSec)} ${meta.prefix}${valStr}`;
          modChipsList.append(chip);
        }
        modChipsBox.classList.remove('hidden');
      } else {
        modChipsBox.classList.add('hidden');
      }

      batchCodeInput.value = batch.meta.batchCode;
      beanNameInput.value = batch.meta.beanName;
      originInput.value = batch.meta.originProcess;
      machineInput.value = batch.meta.machineProfile;
      greenInput.value =
        batch.meta.greenWeightG !== null ? String(batch.meta.greenWeightG) : '';
      roastedInput.value =
        batch.meta.roastedWeightG !== null
          ? String(batch.meta.roastedWeightG)
          : '';
      roastLevelSelect.value = batch.meta.roastLevel;
      selectedRating = batch.meta.rating;
      cuppingInput.value = batch.meta.cuppingNotes;
      syncRatingButtons();
      updateWeightLossPreview();

      if (!dialog.open) {
        dialog.showModal();
      }
      // Render mini chart after modal is visible so Chart.js measures dimensions accurately.
      requestAnimationFrame(() => {
        if (dialog.open && activeBatch && activeBatch.id === batch.id) {
          renderMiniChart(activeBatch);
        }
      });
    },
    setActiveReferenceId(id: string | null) {
      activeReferenceId = id;
      syncReferenceUi();
    },
    close() {
      destroyPreviewChart();
      if (dialog.open) {
        dialog.close();
      }
    },
  };
}
