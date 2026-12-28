import {
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js';
import { calculatePhaseDurations } from '../core/batchMath.ts';
import type { BatchRecord } from '../core/batchTypes.ts';
import { formatMmSs } from '../core/exportFormatters.ts';
import type { RoastPoint } from '../core/roastEngine.ts';
import type { ThemeMode } from './loggerView.ts';

Chart.register(
  LineController,
  LineElement,
  PointElement,
  LinearScale,
  Tooltip,
  Legend,
);

export interface CompareModalController {
  open: (batches: BatchRecord[], theme: ThemeMode) => void;
  setTheme: (theme: ThemeMode) => void;
  close: () => void;
}

const SERIES_COLORS_DARK = ['#F59E0B', '#38BDF8', '#34D399'];
const SERIES_COLORS_LIGHT = ['#D97706', '#0284C7', '#059669'];

function fmtDelta(sec: number | null): string {
  return sec !== null ? formatMmSs(sec) : '--';
}

function getBatchShortLabel(batch: BatchRecord, idx: number): string {
  const bean = batch.meta.beanName.trim();
  const base = bean ? `${bean} (${batch.meta.batchCode})` : batch.meta.batchCode;
  return `${String.fromCharCode(65 + idx)}: ${base}`;
}

export function createCompareModal(): CompareModalController {
  const dialog = document.createElement('dialog');
  dialog.className = 'industrial-dialog';
  dialog.style.width = 'min(96vw, 68rem)';
  dialog.style.backgroundColor = '#14171d';
  dialog.style.color = '#f4f4f5';
  dialog.setAttribute('aria-labelledby', 'compare-modal-title');

  let activeBatches: BatchRecord[] = [];
  let currentTheme: ThemeMode = 'dark';
  let showRor = false;
  let compareChart: Chart | null = null;

  function destroyChart(): void {
    if (compareChart) {
      compareChart.destroy();
      compareChart = null;
    }
  }

  // Header
  const header = document.createElement('div');
  header.className =
    'flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-5 py-3.5';

  const titleWrap = document.createElement('div');
  const title = document.createElement('h2');
  title.id = 'compare-modal-title';
  title.className = 'text-base font-bold';
  title.textContent = 'Perbandingan Batch';
  const sub = document.createElement('p');
  sub.className = 'text-xs opacity-70';
  sub.textContent =
    'Seluruh kurva disejajarkan di 00:00 (CHARGE) dan dipotong tepat di DROP.';
  titleWrap.append(title, sub);

  const headActions = document.createElement('div');
  headActions.className = 'flex items-center gap-2';

  const rorToggleBtn = document.createElement('button');
  rorToggleBtn.type = 'button';
  rorToggleBtn.addEventListener('click', () => {
    showRor = !showRor;
    syncRorToggleStyle();
    renderChart();
  });

  const closeTopBtn = document.createElement('button');
  closeTopBtn.type = 'button';
  closeTopBtn.className =
    'cursor-pointer rounded border border-zinc-600/70 bg-zinc-800/70 px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:border-zinc-400';
  closeTopBtn.textContent = '× Tutup';
  closeTopBtn.addEventListener('click', () => dialog.close());

  headActions.append(rorToggleBtn, closeTopBtn);
  header.append(titleWrap, headActions);

  // Body
  const body = document.createElement('div');
  body.className = 'space-y-4 p-5';

  const chartWrap = document.createElement('div');
  chartWrap.className =
    'relative h-72 w-full rounded-lg border border-zinc-700/60 p-2 sm:h-80';
  const canvas = document.createElement('canvas');
  chartWrap.append(canvas);

  const tableWrap = document.createElement('div');
  tableWrap.className = 'overflow-x-auto rounded-lg border border-zinc-700/60';
  const table = document.createElement('table');
  table.className = 'w-full min-w-[540px] border-collapse text-xs';
  tableWrap.append(table);

  body.append(chartWrap, tableWrap);
  dialog.append(header, body);
  document.body.append(dialog);

  // Always destroy Chart.js instance on dialog close (×, Esc, or Android Back)
  dialog.addEventListener('close', () => {
    destroyChart();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) {
      dialog.close();
    }
  });

  function applyThemeStyles(): void {
    const isDark = currentTheme === 'dark';
    dialog.style.backgroundColor = isDark ? '#14171d' : '#f8fafc';
    dialog.style.color = isDark ? '#f4f4f5' : '#0f172a';
    chartWrap.style.backgroundColor = isDark ? '#0b0d10' : '#ffffff';
    chartWrap.style.borderColor = isDark ? '#27272a' : '#cbd5e1';
    tableWrap.style.borderColor = isDark ? '#27272a' : '#cbd5e1';
    header.style.borderColor = isDark ? '#27272a' : '#cbd5e1';
    closeTopBtn.className = isDark
      ? 'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:border-zinc-500'
      : 'cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:border-slate-500';
    syncRorToggleStyle();
  }

  function syncRorToggleStyle(): void {
    const isDark = currentTheme === 'dark';
    rorToggleBtn.textContent = showRor
      ? '✓ ΔBT (RoR): ON'
      : 'Tampilkan ΔBT (RoR)';
    if (showRor) {
      rorToggleBtn.className =
        'font-mono-tech cursor-pointer rounded-md border border-amber-400 bg-amber-500 px-3 py-1 text-xs font-bold text-zinc-950';
    } else {
      rorToggleBtn.className = isDark
        ? 'font-mono-tech cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs font-semibold text-zinc-200 hover:border-amber-500/60'
        : 'font-mono-tech cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:border-amber-500/60';
    }
  }

  function renderChart(): void {
    destroyChart();
    if (activeBatches.length === 0) return;

    const isDark = currentTheme === 'dark';
    const colors = isDark ? SERIES_COLORS_DARK : SERIES_COLORS_LIGHT;
    const gridColor = isDark
      ? 'rgba(148, 163, 184, 0.14)'
      : 'rgba(71, 85, 105, 0.18)';
    const tickColor = isDark ? '#a1a1aa' : '#334155';
    const titleColor = isDark ? '#d4d4d8' : '#1e293b';

    let maxTemp = 235;
    let maxSec = 600;
    const datasets: Array<{
      label: string;
      data: Array<{ x: number; y: number | null }>;
      yAxisID: 'y' | 'yRor';
      borderColor: string;
      backgroundColor: string;
      borderWidth: number;
      borderDash?: number[];
      pointRadius: number;
      pointHitRadius: number;
      pointHoverRadius: number;
      tension: number;
      spanGaps: boolean;
      parsing: false;
    }> = [];

    activeBatches.forEach((batch, idx) => {
      const color = colors[idx % colors.length];
      const dropEv = batch.summary.events.find((e) => e.type === 'DROP');
      const truncated = dropEv
        ? batch.points.filter((p) => p.timeSec <= dropEv.timeSec)
        : batch.points;

      const btData: Array<{ x: number; y: number | null }> = [];
      const rorData: Array<{ x: number; y: number | null }> = [];
      let prevPt: RoastPoint | null = null;

      for (const pt of truncated) {
        const isGap =
          Boolean(pt.gapBefore) ||
          (prevPt !== null && pt.timeSec - prevPt.timeSec > 3.5);
        if (isGap && prevPt !== null) {
          const gapX = (prevPt.timeSec + 0.05) / 60;
          btData.push({ x: gapX, y: null });
          rorData.push({ x: gapX, y: null });
        }
        const xMin = pt.timeSec / 60;
        if (pt.timeSec > maxSec) maxSec = pt.timeSec;
        if (pt.bt > maxTemp) maxTemp = pt.bt;
        btData.push({ x: xMin, y: pt.bt });
        if (pt.ror !== null && pt.ror >= 0) {
          rorData.push({ x: xMin, y: pt.ror });
        }
        prevPt = pt;
      }

      const shortLbl = getBatchShortLabel(batch, idx);
      datasets.push({
        label: shortLbl,
        data: btData,
        yAxisID: 'y',
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHitRadius: 10,
        pointHoverRadius: 4,
        tension: 0.2,
        spanGaps: false,
        parsing: false,
      });

      if (showRor) {
        datasets.push({
          label: `${String.fromCharCode(65 + idx)} ΔBT`,
          data: rorData,
          yAxisID: 'yRor',
          borderColor: color,
          backgroundColor: color,
          borderWidth: 1.5,
          borderDash: [5, 4],
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0.25,
          spanGaps: false,
          parsing: false,
        });
      }
    });

    const xMaxMin = Math.max(10, Math.ceil(maxSec / 60 + 0.5));
    const yMax = maxTemp > 250 ? 300 : 280;

    compareChart = new Chart(canvas, {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: {
          mode: 'nearest',
          intersect: false,
        },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'start',
            labels: {
              color: titleColor,
              boxWidth: 14,
              boxHeight: 2,
              font: {
                family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                size: 11,
              },
            },
          },
          tooltip: {
            backgroundColor: isDark
              ? 'rgba(15, 23, 42, 0.94)'
              : 'rgba(255, 255, 255, 0.96)',
            titleColor: isDark ? '#f8fafc' : '#0f172a',
            bodyColor: isDark ? '#e2e8f0' : '#1e293b',
            borderColor: isDark ? '#334155' : '#cbd5e1',
            borderWidth: 1,
            callbacks: {
              title(items) {
                const first = items[0];
                if (!first) return '';
                return `Waktu ${formatMmSs((first.parsed.x ?? 0) * 60)}`;
              },
            },
          },
        },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: xMaxMin,
            grid: { color: gridColor },
            ticks: {
              color: tickColor,
              stepSize: 1,
              font: {
                family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                size: 11,
              },
            },
            title: {
              display: true,
              text: 'Menit',
              color: titleColor,
              font: { size: 11 },
            },
          },
          y: {
            type: 'linear',
            position: 'left',
            min: 0,
            max: yMax,
            grid: { color: gridColor },
            ticks: {
              color: tickColor,
              stepSize: 25,
              font: {
                family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                size: 11,
              },
            },
            title: {
              display: true,
              text: 'BT (°C)',
              color: titleColor,
              font: { size: 11 },
            },
          },
          yRor: {
            type: 'linear',
            position: 'right',
            display: showRor,
            min: 0,
            max: 35,
            grid: { drawOnChartArea: false },
            ticks: {
              color: isDark ? '#fbbf24' : '#b45309',
              stepSize: 5,
              font: {
                family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                size: 11,
              },
            },
            title: {
              display: showRor,
              text: 'RoR (°C/m)',
              color: isDark ? '#fbbf24' : '#b45309',
              font: { size: 11 },
            },
          },
        },
      },
    });
  }

  function renderTable(): void {
    const isDark = currentTheme === 'dark';
    const colors = isDark ? SERIES_COLORS_DARK : SERIES_COLORS_LIGHT;
    const borderCls = isDark ? 'border-zinc-800' : 'border-slate-200';
    const headBgCls = isDark ? 'bg-[#0d1117]' : 'bg-slate-100';
    const mutedCls = isDark ? 'text-zinc-400' : 'text-slate-500';

    table.replaceChildren();

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.className = `${headBgCls} border-b ${borderCls}`;

    const thLabel = document.createElement('th');
    thLabel.className = `px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wider ${mutedCls}`;
    thLabel.textContent = 'Metrik';
    headRow.append(thLabel);

    activeBatches.forEach((b, idx) => {
      const th = document.createElement('th');
      th.className = 'px-3 py-2 text-left font-mono-tech text-[11px] font-bold';
      th.style.color = colors[idx % colors.length];
      th.textContent = getBatchShortLabel(b, idx);
      headRow.append(th);
    });
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement('tbody');

    const rows: Array<{
      label: string;
      getValue: (b: BatchRecord) => string;
    }> = [
      {
        label: 'Bean / Kode',
        getValue: (b) =>
          b.meta.beanName.trim()
            ? `${b.meta.beanName.trim()} · ${b.meta.batchCode}`
            : b.meta.batchCode,
      },
      {
        label: 'Mode',
        getValue: (b) => b.sourceMode,
      },
      {
        label: 'Charge',
        getValue: (b) => {
          const ev = b.summary.events.find((e) => e.type === 'CHARGE');
          return ev ? `${ev.bt.toFixed(1)} °C` : '--';
        },
      },
      {
        label: 'TP',
        getValue: (b) => {
          const ev = b.summary.events.find((e) => e.type === 'TP');
          return ev ? `${formatMmSs(ev.timeSec)} · ${ev.bt.toFixed(1)} °C` : '--';
        },
      },
      {
        label: 'CHG→TP',
        getValue: (b) => fmtDelta(calculatePhaseDurations(b.summary).chgToTpSec),
      },
      {
        label: 'TP→DE',
        getValue: (b) => fmtDelta(calculatePhaseDurations(b.summary).tpToDeSec),
      },
      {
        label: 'DE→FC',
        getValue: (b) => fmtDelta(calculatePhaseDurations(b.summary).midSec),
      },
      {
        label: 'FC→DROP',
        getValue: (b) => fmtDelta(calculatePhaseDurations(b.summary).devSec),
      },
      {
        label: 'DTR %',
        getValue: (b) =>
          b.summary.phases.devPct !== null
            ? `${b.summary.phases.devPct.toFixed(1)}%`
            : '--',
      },
      {
        label: 'Total',
        getValue: (b) => formatMmSs(b.summary.durationSec),
      },
      {
        label: 'Drop',
        getValue: (b) => {
          const ev = b.summary.events.find((e) => e.type === 'DROP');
          return ev ? `${ev.bt.toFixed(1)} °C` : '--';
        },
      },
      {
        label: 'Susut %',
        getValue: (b) =>
          b.meta.weightLossPct !== null
            ? `${b.meta.weightLossPct.toFixed(1)}%`
            : '--',
      },
      {
        label: 'BBP',
        getValue: (b) => {
          const bbp = b.bbp ?? b.summary.bbp;
          return bbp ? formatMmSs(bbp.durationSec) : '--';
        },
      },
      {
        label: 'Rating',
        getValue: (b) => (b.meta.rating !== null ? `★ ${b.meta.rating}/5` : '--'),
      },
    ];

    rows.forEach((rowDef, rIdx) => {
      const tr = document.createElement('tr');
      const zebra =
        rIdx % 2 === 1
          ? isDark
            ? 'bg-zinc-900/40'
            : 'bg-slate-50'
          : '';
      tr.className = `border-b ${borderCls} last:border-b-0 ${zebra}`;

      const tdLbl = document.createElement('td');
      tdLbl.className = `whitespace-nowrap px-3 py-1.5 font-semibold ${mutedCls}`;
      tdLbl.textContent = rowDef.label;
      tr.append(tdLbl);

      activeBatches.forEach((b) => {
        const td = document.createElement('td');
        td.className = 'font-mono-tech whitespace-nowrap px-3 py-1.5';
        td.textContent = rowDef.getValue(b);
        tr.append(td);
      });
      tbody.append(tr);
    });

    table.append(tbody);
  }

  applyThemeStyles();

  return {
    open(batches: BatchRecord[], theme: ThemeMode) {
      destroyChart();
      activeBatches = batches.slice(0, 3);
      currentTheme = theme;
      showRor = false;
      applyThemeStyles();
      renderTable();

      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => {
        if (dialog.open && activeBatches.length > 0) {
          renderChart();
        }
      });
    },
    setTheme(theme: ThemeMode) {
      currentTheme = theme;
      applyThemeStyles();
      if (dialog.open && activeBatches.length > 0) {
        renderChart();
        renderTable();
      }
    },
    close() {
      destroyChart();
      if (dialog.open) {
        dialog.close();
      }
    },
  };
}
