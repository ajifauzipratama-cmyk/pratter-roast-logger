import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import {
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
} from 'chart.js';
import {
  buildModulatorStepSeries,
  calculatePhaseDurations,
} from './batchMath.ts';
import type { BatchRecord } from './batchTypes.ts';
import { base64ToBytes } from './binary.ts';
import { createChartScopePlugin } from '../ui/chartScopePlugin.ts';

export {
  buildAllBatchesJson,
  buildBatchCsv,
  buildBatchFilename,
  buildBatchJson,
  escapeCsvCell,
  formatMmSs,
  sanitizeFilenamePart,
  truncatePointsAtDrop,
} from './exportFormatters.ts';
import { truncatePointsAtDrop } from './exportFormatters.ts';

Chart.register(LineController, LineElement, PointElement, LinearScale, Legend);

export type PngReportTheme = 'light' | 'dark';

export interface ExportResult {
  status: 'shared' | 'downloaded' | 'cancelled';
  filename: string;
}

interface ExportPalette {
  pageBg: string;
  headerBg: string;
  footerBg: string;
  border: string;
  titleText: string;
  subText: string;
  mutedText: string;
  gridColor: string;
  tickColor: string;
  axisTitleColor: string;
  rorTickColor: string;
  btLine: string;
  rorLine: string;
  etLine: string;
  legendText: string;
  badgeLiveBg: string;
  badgeLiveBorder: string;
  badgeLiveText: string;
  badgeMockBg: string;
  badgeMockBorder: string;
  badgeMockText: string;
  footerAccent: string;
}

function getExportPalette(theme: PngReportTheme): ExportPalette {
  if (theme === 'dark') {
    return {
      pageBg: '#0B0D10',
      headerBg: '#14171D',
      footerBg: '#14171D',
      border: '#2A323E',
      titleText: '#F4F4F5',
      subText: '#D4D4D8',
      mutedText: '#94A3B8',
      gridColor: 'rgba(148, 163, 184, 0.16)',
      tickColor: '#A1A1AA',
      axisTitleColor: '#D4D4D8',
      rorTickColor: '#FBBF24',
      btLine: '#38BDF8',
      rorLine: '#F59E0B',
      etLine: '#F87171',
      legendText: '#E4E4E7',
      badgeLiveBg: 'rgba(6, 78, 59, 0.75)',
      badgeLiveBorder: '#10B981',
      badgeLiveText: '#6EE7B7',
      badgeMockBg: 'rgba(120, 53, 15, 0.75)',
      badgeMockBorder: '#F59E0B',
      badgeMockText: '#FCD34D',
      footerAccent: '#38BDF8',
    };
  }

  return {
    pageBg: '#FFFFFF',
    headerBg: '#F8FAFC',
    footerBg: '#F8FAFC',
    border: '#CBD5E1',
    titleText: '#0F172A',
    subText: '#334155',
    mutedText: '#64748B',
    gridColor: 'rgba(100, 116, 139, 0.18)',
    tickColor: '#475569',
    axisTitleColor: '#1E293B',
    rorTickColor: '#B45309',
    btLine: '#0284C7',
    rorLine: '#D97706',
    etLine: '#DC2626',
    legendText: '#1E293B',
    badgeLiveBg: '#DCFCE7',
    badgeLiveBorder: '#16A34A',
    badgeLiveText: '#166534',
    badgeMockBg: '#FEF3C7',
    badgeMockBorder: '#D97706',
    badgeMockText: '#92400E',
    footerAccent: '#0284C7',
  };
}

function formatShortMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtDelta(sec: number | null): string {
  return sec !== null ? formatShortMmSs(sec) : '--';
}

const PNG_WATERMARK = 'Roast Studio v0.5.3';
const ET_DATASET_LABEL = 'ET (°C)';

function truncateText(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function fitTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidthPx: number,
): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (maxWidthPx <= 0 || !singleLine) {
    return '';
  }
  if (ctx.measureText(singleLine).width <= maxWidthPx) {
    return singleLine;
  }
  let lo = 0;
  let hi = singleLine.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${singleLine.slice(0, mid).trimEnd()}…`;
    if (ctx.measureText(candidate).width <= maxWidthPx) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${singleLine.slice(0, lo).trimEnd()}…` : '…';
}

/**
 * Renders a crisp 1600x900 PNG roast profile report (Scope/Classic style)
 * using the shared `chartScopePlugin`.
 * Supports 'light' (default print/clean) and 'dark' (#0B0D10).
 * Returns raw base64 string (without `data:image/png;base64,` prefix).
 */
export function renderBatchChartPngBase64(
  batch: BatchRecord,
  theme: PngReportTheme = 'light',
): string {
  const OUT_W = 1600;
  const OUT_H = 900;
  const CHART_W = 1520;
  const CHART_H = 656;

  const palette = getExportPalette(theme);
  const durations = calculatePhaseDurations(batch.summary);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = OUT_W;
  outCanvas.height = OUT_H;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Canvas 2D context tidak tersedia untuk ekspor PNG.');
  }

  // Solid background (never transparent)
  outCtx.fillStyle = palette.pageBg;
  outCtx.fillRect(0, 0, OUT_W, OUT_H);

  // Header band
  outCtx.fillStyle = palette.headerBg;
  outCtx.fillRect(0, 0, OUT_W, 102);
  outCtx.strokeStyle = palette.border;
  outCtx.lineWidth = 2;
  outCtx.beginPath();
  outCtx.moveTo(0, 102);
  outCtx.lineTo(OUT_W, 102);
  outCtx.stroke();

  const beanTitle = batch.meta.beanName.trim() || 'Roast Report';
  const dateLabel = new Date(batch.createdAtIso).toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  // Top-left batch code + LIVE/MOCK badge
  const codeText = batch.meta.batchCode;
  outCtx.font = '700 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillStyle = palette.mutedText;
  outCtx.fillText(codeText, 40, 38);
  const codeWidth = outCtx.measureText(codeText).width;

  const isLive = batch.sourceMode === 'LIVE';
  const badgeX = 40 + codeWidth + 14;
  const badgeText = batch.sourceMode;
  outCtx.font = '700 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const badgeW = outCtx.measureText(badgeText).width + 18;
  outCtx.fillStyle = isLive ? palette.badgeLiveBg : palette.badgeMockBg;
  outCtx.strokeStyle = isLive ? palette.badgeLiveBorder : palette.badgeMockBorder;
  outCtx.lineWidth = 1.5;
  outCtx.beginPath();
  outCtx.roundRect(badgeX, 20, badgeW, 24, 5);
  outCtx.fill();
  outCtx.stroke();
  outCtx.fillStyle = isLive ? palette.badgeLiveText : palette.badgeMockText;
  outCtx.textBaseline = 'middle';
  outCtx.fillText(badgeText, badgeX + 9, 32.5);
  outCtx.textBaseline = 'alphabetic';

  // Main bean title
  outCtx.fillStyle = palette.titleText;
  outCtx.font = '700 32px system-ui, -apple-system, sans-serif';
  outCtx.fillText(truncateText(beanTitle, 52), 40, 82);

  // Header right: date/time + roast level (or Read-Only Profile fallback)
  outCtx.textAlign = 'right';
  outCtx.fillStyle = palette.mutedText;
  outCtx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(dateLabel, OUT_W - 40, 38);
  outCtx.fillStyle = palette.subText;
  outCtx.font = '600 18px system-ui, -apple-system, sans-serif';
  outCtx.fillText(batch.meta.roastLevel || 'Read-Only Profile', OUT_W - 40, 78);
  outCtx.textAlign = 'left';

  // Offscreen Chart.js canvas with mandatory non-responsive options
  const chartCanvas = document.createElement('canvas');
  chartCanvas.width = CHART_W;
  chartCanvas.height = CHART_H;

  const plottedPoints = truncatePointsAtDrop(batch.points, batch.summary.events);
  const btData: Array<{ x: number; y: number | null }> = [];
  const rorData: Array<{ x: number; y: number | null }> = [];
  const etData: Array<{ x: number; y: number | null }> = [];
  let hasEtPoints = false;

  let prevPt: (typeof plottedPoints)[number] | null = null;
  for (const pt of plottedPoints) {
    const isGap =
      Boolean(pt.gapBefore) || (prevPt !== null && pt.timeSec - prevPt.timeSec > 3.5);
    if (isGap && prevPt !== null) {
      const gapX = (prevPt.timeSec + 0.05) / 60;
      btData.push({ x: gapX, y: null });
      rorData.push({ x: gapX, y: null });
      etData.push({ x: gapX, y: null });
    }
    const min = pt.timeSec / 60;
    btData.push({ x: min, y: pt.bt });
    if (pt.ror !== null && pt.ror >= 0) {
      rorData.push({ x: min, y: pt.ror });
    }
    if (pt.et !== null) {
      hasEtPoints = true;
      etData.push({ x: min, y: pt.et });
    }
    prevPt = pt;
  }
  const hasEtData = batch.summary.enableEt && hasEtPoints;

  let maxTemp = 230;
  for (const pt of plottedPoints) {
    if (pt.bt > maxTemp) maxTemp = pt.bt;
    if (hasEtData && pt.et !== null && pt.et > maxTemp) maxTemp = pt.et;
  }
  const yMax = maxTemp > 250 ? 300 : 280;
  const maxMin = Math.max(
    10,
    Math.ceil(
      (plottedPoints.length > 0
        ? plottedPoints[plottedPoints.length - 1].timeSec
        : batch.summary.durationSec) /
        60 +
        0.5,
    ),
  );

  const dropEv = batch.summary.events.find((e) => e.type === 'DROP');
  const modEndTimeSec = dropEv ? dropEv.timeSec : batch.summary.durationSec;
  const rawMods = Array.isArray(batch.modulators)
    ? dropEv
      ? batch.modulators.filter((m) => m.timeSec <= dropEv.timeSec)
      : batch.modulators
    : [];
  const hasModulators = rawMods.length > 0;
  const gasSeries = hasModulators
    ? buildModulatorStepSeries(rawMods, 'gas', modEndTimeSec)
    : [];
  const airSeries = hasModulators
    ? buildModulatorStepSeries(rawMods, 'airflow', modEndTimeSec)
    : [];
  const drumSeries = hasModulators
    ? buildModulatorStepSeries(rawMods, 'drum', modEndTimeSec)
    : [];

  const isDark = theme === 'dark';
  const extraDatasets = hasModulators
    ? [
        ...(gasSeries.length > 0
          ? [
              {
                label: 'Gas',
                data: gasSeries.map((p) => ({ x: p.x / 60, y: p.y })),
                yAxisID: 'yMod',
                stepped: 'before' as const,
                borderColor: isDark
                  ? 'rgba(249, 115, 22, 0.72)'
                  : 'rgba(234, 88, 12, 0.78)',
                backgroundColor: isDark
                  ? 'rgba(249, 115, 22, 0.72)'
                  : 'rgba(234, 88, 12, 0.78)',
                borderWidth: 2,
                pointRadius: 2.5,
                spanGaps: false,
                parsing: false as const,
              },
            ]
          : []),
        ...(airSeries.length > 0
          ? [
              {
                label: 'Airflow',
                data: airSeries.map((p) => ({ x: p.x / 60, y: p.y })),
                yAxisID: 'yMod',
                stepped: 'before' as const,
                borderColor: isDark
                  ? 'rgba(34, 211, 238, 0.72)'
                  : 'rgba(8, 145, 178, 0.78)',
                backgroundColor: isDark
                  ? 'rgba(34, 211, 238, 0.72)'
                  : 'rgba(8, 145, 178, 0.78)',
                borderWidth: 2,
                pointRadius: 2.5,
                spanGaps: false,
                parsing: false as const,
              },
            ]
          : []),
        ...(drumSeries.length > 0
          ? [
              {
                label: 'Drum',
                data: drumSeries.map((p) => ({ x: p.x / 60, y: p.y })),
                yAxisID: 'yMod',
                stepped: 'before' as const,
                borderColor: isDark
                  ? 'rgba(167, 139, 250, 0.72)'
                  : 'rgba(124, 58, 237, 0.78)',
                backgroundColor: isDark
                  ? 'rgba(167, 139, 250, 0.72)'
                  : 'rgba(124, 58, 237, 0.78)',
                borderWidth: 2,
                pointRadius: 2.5,
                spanGaps: false,
                parsing: false as const,
              },
            ]
          : []),
      ]
    : [];

  const chart = new Chart(chartCanvas, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'BT (°C)',
          data: btData,
          yAxisID: 'y',
          borderColor: palette.btLine,
          backgroundColor: palette.btLine,
          borderWidth: 3,
          pointRadius: 0,
          tension: 0.2,
          spanGaps: false,
          parsing: false,
        },
        {
          label: 'ΔBT (RoR)',
          data: rorData,
          yAxisID: 'yRor',
          borderColor: palette.rorLine,
          backgroundColor: palette.rorLine,
          borderWidth: 2.3,
          pointRadius: 0,
          tension: 0.25,
          spanGaps: false,
          parsing: false,
        },
        {
          label: ET_DATASET_LABEL,
          data: hasEtData ? etData : [],
          yAxisID: 'y',
          borderColor: palette.etLine,
          backgroundColor: palette.etLine,
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
          spanGaps: false,
          hidden: !hasEtData,
          parsing: false,
        },
        ...extraDatasets,
      ],
    },
    options: {
      responsive: false,
      animation: false,
      devicePixelRatio: 1,
      layout: {
        padding: {
          top: 8,
          right: 6,
          bottom: 4,
          left: 6,
        },
      },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          align: 'end',
          labels: {
            color: palette.legendText,
            boxWidth: 16,
            boxHeight: 3,
            padding: 14,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
              weight: 'bold',
            },
            filter: (item, data) => {
              const ds =
                item.datasetIndex !== undefined
                  ? data.datasets[item.datasetIndex]
                  : undefined;
              if (ds?.label === ET_DATASET_LABEL && !hasEtData) {
                return false;
              }
              return true;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: maxMin,
          grid: { color: palette.gridColor },
          ticks: {
            color: palette.tickColor,
            stepSize: 1,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: {
            display: true,
            text: 'Menit',
            color: palette.axisTitleColor,
            font: { size: 13, weight: 'bold' },
          },
        },
        y: {
          type: 'linear',
          position: 'left',
          min: 0,
          max: yMax,
          grid: { color: palette.gridColor },
          ticks: {
            color: palette.tickColor,
            stepSize: 25,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: {
            display: true,
            text: 'Suhu (°C)',
            color: palette.axisTitleColor,
            font: { size: 13, weight: 'bold' },
          },
        },
        yRor: {
          type: 'linear',
          position: 'right',
          min: 0,
          max: 35,
          grid: { drawOnChartArea: false },
          ticks: {
            color: palette.rorTickColor,
            stepSize: 5,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: {
            display: true,
            text: 'RoR (°C/m)',
            color: palette.rorTickColor,
            font: { size: 13, weight: 'bold' },
          },
        },
        ...(hasModulators
          ? {
              yMod: {
                type: 'linear' as const,
                display: false,
                min: -20,
                max: 400,
              },
            }
          : {}),
      },
    },
    plugins: [
      createChartScopePlugin({
        theme,
        mode: 'export',
        events: batch.summary.events,
        phases: batch.summary.phases,
        elapsedSec: batch.summary.durationSec,
        isLiveRoasting: false,
        currentPoint: null,
        projectionEndLabel: null,
        ...(hasModulators ? { modulators: rawMods } : {}),
        fillBackground: true,
      }),
    ],
  });

  try {
    outCtx.drawImage(chartCanvas, 40, 114, CHART_W, CHART_H);
  } finally {
    chart.destroy();
  }

  // Footer band
  const footerTop = 782;
  outCtx.fillStyle = palette.footerBg;
  outCtx.fillRect(0, footerTop, OUT_W, OUT_H - footerTop);
  outCtx.strokeStyle = palette.border;
  outCtx.lineWidth = 2;
  outCtx.beginPath();
  outCtx.moveTo(0, footerTop);
  outCtx.lineTo(OUT_W, footerTop);
  outCtx.stroke();

  // Footer Row 1: Delta Phase Durations
  const { devPct } = batch.summary.phases;
  const dtrText = devPct !== null ? `${devPct.toFixed(1)}%` : '--';
  const line1 = [
    `TOTAL ${formatShortMmSs(batch.summary.durationSec)}`,
    `CHG→TP ${fmtDelta(durations.chgToTpSec)}`,
    `TP→DE ${fmtDelta(durations.tpToDeSec)}`,
    `DE→FC ${fmtDelta(durations.midSec)}`,
    `FC→DROP ${fmtDelta(durations.devSec)} (DTR ${dtrText})`,
  ].join('   |   ');

  // Footer Row 2: Metadata
  const weightPart =
    batch.meta.greenWeightG !== null && batch.meta.roastedWeightG !== null
      ? `BERAT ${batch.meta.greenWeightG}→${batch.meta.roastedWeightG}g${
          batch.meta.weightLossPct !== null
            ? ` · ${batch.meta.weightLossPct.toFixed(1)}%`
            : ''
        }`
      : 'BERAT --';

  const refLabel = batch.referenceBatchLabel ?? batch.summary.referenceBatchLabel;
  const bbp = batch.bbp ?? batch.summary.bbp;
  const bbpPart = bbp
    ? `BBP ${formatShortMmSs(bbp.durationSec)} · Min ${
        bbp.minTempC !== null ? `${bbp.minTempC.toFixed(1)}°C` : '--'
      } · Pulih ${bbp.recoverySec !== null ? formatShortMmSs(bbp.recoverySec) : '--'}`
    : '';

  const line2Raw = [
    weightPart,
    batch.meta.originProcess ? `ORIGIN ${truncateText(batch.meta.originProcess, 24)}` : '',
    batch.meta.rating !== null ? `RATING ${batch.meta.rating}/5` : '',
    batch.meta.machineProfile ? `MESIN ${truncateText(batch.meta.machineProfile, 48)}` : '',
    refLabel ? `REF ${truncateText(refLabel, 28)}` : '',
    bbpPart,
  ]
    .filter(Boolean)
    .join('   |   ');

  const notesJoined = [
    batch.summary.notes.length > 0
      ? batch.summary.notes.map((n) => `${formatShortMmSs(n.timeSec)} ${n.text}`).join('; ')
      : '',
    batch.meta.cuppingNotes.trim(),
  ]
    .filter(Boolean)
    .join(' · ');

  outCtx.fillStyle = palette.titleText;
  outCtx.font = '700 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(line1, 40, footerTop + 34);

  outCtx.fillStyle = palette.footerAccent;
  outCtx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(fitTextToWidth(outCtx, line2Raw, OUT_W - 80), 40, footerTop + 66);

  // Right-aligned thin watermark on footer row 3
  outCtx.save();
  outCtx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const wmWidth = outCtx.measureText(PNG_WATERMARK).width;
  outCtx.fillStyle = palette.mutedText;
  outCtx.globalAlpha = theme === 'dark' ? 0.65 : 0.75;
  outCtx.textAlign = 'right';
  outCtx.fillText(PNG_WATERMARK, OUT_W - 40, footerTop + 98);
  outCtx.restore();

  if (notesJoined) {
    outCtx.fillStyle = palette.mutedText;
    outCtx.font = '500 14px system-ui, -apple-system, sans-serif';
    const maxNotesWidth = OUT_W - 80 - wmWidth - 28;
    outCtx.fillText(
      fitTextToWidth(outCtx, `Catatan: ${notesJoined}`, maxNotesWidth),
      40,
      footerTop + 98,
    );
  }

  const dataUrl = outCanvas.toDataURL('image/png');
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}

function isShareCancelledError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('cancel') ||
    lower.includes('dismiss') ||
    lower.includes('abort') ||
    lower.includes('closed')
  );
}

/**
 * Exports a file via Capacitor Cache + Share Sheet on Android Native,
 * or triggers a Blob download in Web Preview.
 * Quietly returns status: 'cancelled' when the user dismisses the Android Share Sheet.
 */
export async function exportFile(params: {
  filename: string;
  content: string;
  mimeType: string;
  isBase64?: boolean;
  title?: string;
}): Promise<ExportResult> {
  const { filename, content, mimeType, isBase64 = false, title } = params;

  if (Capacitor.isNativePlatform()) {
    await Filesystem.writeFile({
      path: filename,
      data: content,
      directory: Directory.Cache,
      ...(isBase64 ? {} : { encoding: Encoding.UTF8 }),
    });

    const { uri } = await Filesystem.getUri({
      directory: Directory.Cache,
      path: filename,
    });

    try {
      await Share.share({
        title: title ?? filename,
        dialogTitle: title ?? filename,
        files: [uri],
      });
      return { status: 'shared', filename };
    } catch (err) {
      if (isShareCancelledError(err)) {
        return { status: 'cancelled', filename };
      }
      throw err;
    }
  }

  // Web Preview fallback: Blob download
  const blobPart: BlobPart = isBase64
    ? new Uint8Array(base64ToBytes(content))
    : content;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { status: 'downloaded', filename };
}
