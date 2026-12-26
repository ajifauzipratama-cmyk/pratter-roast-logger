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
  type Plugin,
} from 'chart.js';
import { base64ToBytes } from './binary.ts';
import type { BatchRecord } from './batchTypes.ts';
import { formatMmSs } from './exportFormatters.ts';
import type { RoastEvent } from './roastEngine.ts';

export {
  buildAllBatchesJson,
  buildBatchCsv,
  buildBatchFilename,
  buildBatchJson,
  escapeCsvCell,
  formatMmSs,
  sanitizeFilenamePart,
} from './exportFormatters.ts';

Chart.register(LineController, LineElement, PointElement, LinearScale, Legend);

export interface ExportResult {
  status: 'shared' | 'downloaded' | 'cancelled';
  filename: string;
}

function createExportMarkersPlugin(events: RoastEvent[]): Plugin<'line'> {
  const colorByType: Record<RoastEvent['type'], string> = {
    CHARGE: '#e4e4e7',
    TP: '#a78bfa',
    DRY_END: '#fbbf24',
    FC_START: '#fb7185',
    DROP: '#34d399',
  };

  return {
    id: 'exportEventMarkers',
    afterDatasetsDraw(chart) {
      const xScale = chart.scales.x;
      const yScale = chart.scales.y;
      if (!xScale || !yScale || events.length === 0) {
        return;
      }
      const ctx = chart.ctx;
      ctx.save();
      ctx.font = '700 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      events.forEach((ev, idx) => {
        const x = xScale.getPixelForValue(ev.timeSec / 60);
        if (x < chart.chartArea.left || x > chart.chartArea.right) {
          return;
        }
        const y = yScale.getPixelForValue(ev.bt);
        const color = colorByType[ev.type];

        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(x, chart.chartArea.top);
        ctx.lineTo(x, chart.chartArea.bottom);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#0B0D10';
        ctx.stroke();

        const label = `${ev.label}${ev.source === 'auto' ? '*' : ''} ${ev.bt.toFixed(1)}°`;
        const w = ctx.measureText(label).width + 14;
        const h = 24;
        const px = Math.min(
          chart.chartArea.right - w / 2 - 4,
          Math.max(chart.chartArea.left + w / 2 + 4, x),
        );
        const py = chart.chartArea.top + 18 + (idx % 2) * 28;

        ctx.fillStyle = 'rgba(11, 13, 16, 0.92)';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(px - w / 2, py - h / 2, w, h, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(label, px, py + 0.5);
      });
      ctx.restore();
    },
  };
}

/**
 * Renders a crisp 1600x900 PNG roast profile report on a solid #0B0D10 background.
 * Returns raw base64 string (without `data:image/png;base64,` prefix).
 */
export function renderBatchChartPngBase64(batch: BatchRecord): string {
  const OUT_W = 1600;
  const OUT_H = 900;
  const CHART_W = 1520;
  const CHART_H = 660;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = OUT_W;
  outCanvas.height = OUT_H;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Canvas 2D context tidak tersedia untuk ekspor PNG.');
  }

  // Solid dark background (never transparent)
  outCtx.fillStyle = '#0B0D10';
  outCtx.fillRect(0, 0, OUT_W, OUT_H);

  // Header band
  outCtx.fillStyle = '#14171D';
  outCtx.fillRect(0, 0, OUT_W, 108);
  outCtx.strokeStyle = '#2A323E';
  outCtx.lineWidth = 2;
  outCtx.beginPath();
  outCtx.moveTo(0, 108);
  outCtx.lineTo(OUT_W, 108);
  outCtx.stroke();

  const beanTitle = batch.meta.beanName.trim() || 'Roast Profile';
  const dateLabel = new Date(batch.createdAtIso).toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  outCtx.fillStyle = '#38BDF8';
  outCtx.font = '700 18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(`ROAST REPORT  ·  ${batch.meta.batchCode}  ·  ${batch.sourceMode}`, 40, 42);

  outCtx.fillStyle = '#F4F4F5';
  outCtx.font = '700 32px system-ui, -apple-system, sans-serif';
  outCtx.fillText(beanTitle, 40, 84);

  outCtx.fillStyle = '#A1A1AA';
  outCtx.font = '500 18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.textAlign = 'right';
  outCtx.fillText(dateLabel, OUT_W - 40, 42);
  const subMeta = [batch.meta.originProcess, batch.meta.roastLevel]
    .filter(Boolean)
    .join(' · ');
  if (subMeta) {
    outCtx.fillStyle = '#D4D4D8';
    outCtx.fillText(subMeta, OUT_W - 40, 82);
  }
  outCtx.textAlign = 'left';

  // Offscreen Chart.js canvas with mandatory non-responsive options
  const chartCanvas = document.createElement('canvas');
  chartCanvas.width = CHART_W;
  chartCanvas.height = CHART_H;

  const enableEt = batch.summary.enableEt;
  const btData = batch.points.map((p) => ({ x: p.timeSec / 60, y: p.bt }));
  const rorData = batch.points
    .filter((p) => p.ror !== null && p.ror >= 0)
    .map((p) => ({ x: p.timeSec / 60, y: p.ror as number }));
  const etData = enableEt
    ? batch.points
        .filter((p) => p.et !== null)
        .map((p) => ({ x: p.timeSec / 60, y: p.et as number }))
    : [];

  let maxTemp = 240;
  for (const pt of batch.points) {
    if (pt.bt > maxTemp) maxTemp = pt.bt;
    if (enableEt && pt.et !== null && pt.et > maxTemp) maxTemp = pt.et;
  }
  const yMax = maxTemp > 245 ? 300 : 250;
  const maxMin = Math.max(
    10,
    Math.ceil(
      (batch.points.length > 0
        ? batch.points[batch.points.length - 1].timeSec
        : batch.summary.durationSec) /
        60 +
        0.5,
    ),
  );

  const chart = new Chart(chartCanvas, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'BT (°C)',
          data: btData,
          yAxisID: 'y',
          borderColor: '#38BDF8',
          backgroundColor: '#38BDF8',
          borderWidth: 3,
          pointRadius: 0,
          tension: 0.2,
          parsing: false,
        },
        {
          label: 'ΔBT (RoR)',
          data: rorData,
          yAxisID: 'yRor',
          borderColor: '#F59E0B',
          backgroundColor: '#F59E0B',
          borderWidth: 2.4,
          pointRadius: 0,
          tension: 0.25,
          parsing: false,
        },
        {
          label: 'ET (°C)',
          data: etData,
          yAxisID: 'y',
          borderColor: '#F87171',
          backgroundColor: '#F87171',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
          hidden: !enableEt,
          parsing: false,
        },
      ],
    },
    options: {
      responsive: false,
      animation: false,
      devicePixelRatio: 1,
      plugins: {
        legend: {
          display: true,
          position: 'top',
          align: 'start',
          labels: {
            color: '#E4E4E7',
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 14,
            },
            filter: (item) => !(item.datasetIndex === 2 && !enableEt),
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: maxMin,
          grid: { color: 'rgba(148, 163, 184, 0.16)' },
          ticks: {
            color: '#A1A1AA',
            stepSize: 1,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: { display: true, text: 'Menit', color: '#D4D4D8', font: { size: 14 } },
        },
        y: {
          type: 'linear',
          position: 'left',
          min: 0,
          max: yMax,
          grid: { color: 'rgba(148, 163, 184, 0.16)' },
          ticks: {
            color: '#A1A1AA',
            stepSize: 25,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: { display: true, text: 'Suhu (°C)', color: '#D4D4D8', font: { size: 14 } },
        },
        yRor: {
          type: 'linear',
          position: 'right',
          min: 0,
          max: 35,
          grid: { drawOnChartArea: false },
          ticks: {
            color: '#FBBF24',
            stepSize: 5,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 13,
            },
          },
          title: { display: true, text: 'RoR (°C/m)', color: '#FBBF24', font: { size: 14 } },
        },
      },
    },
    plugins: [
      {
        id: 'solidDarkBg',
        beforeDraw(c) {
          c.ctx.save();
          c.ctx.fillStyle = '#0B0D10';
          c.ctx.fillRect(0, 0, c.width, c.height);
          c.ctx.restore();
        },
      },
      createExportMarkersPlugin(batch.summary.events),
    ],
  });

  try {
    outCtx.drawImage(chartCanvas, 40, 122, CHART_W, CHART_H);
  } finally {
    chart.destroy();
  }

  // Bottom summary band
  outCtx.fillStyle = '#14171D';
  outCtx.fillRect(0, 796, OUT_W, 104);
  outCtx.strokeStyle = '#2A323E';
  outCtx.lineWidth = 2;
  outCtx.beginPath();
  outCtx.moveTo(0, 796);
  outCtx.lineTo(OUT_W, 796);
  outCtx.stroke();

  const evBy = (type: RoastEvent['type']) =>
    batch.summary.events.find((e) => e.type === type);
  const evText = (type: RoastEvent['type'], label: string) => {
    const ev = evBy(type);
    return ev ? `${label} ${formatMmSs(ev.timeSec)} (${ev.bt.toFixed(1)}°)` : `${label} --`;
  };

  const { dryPct, midPct, devPct } = batch.summary.phases;
  const line1 = [
    `TOTAL ${formatMmSs(batch.summary.durationSec)}`,
    evText('CHARGE', 'CHG'),
    evText('TP', 'TP'),
    evText('DRY_END', 'DE'),
    evText('FC_START', 'FC'),
    evText('DROP', 'DROP'),
  ].join('   |   ');

  const weightPart =
    batch.meta.greenWeightG !== null && batch.meta.roastedWeightG !== null
      ? `BERAT ${batch.meta.greenWeightG}g -> ${batch.meta.roastedWeightG}g` +
        (batch.meta.weightLossPct !== null
          ? ` (Susut ${batch.meta.weightLossPct.toFixed(1)}%)`
          : '')
      : 'BERAT --';

  const line2 = [
    `DRY ${dryPct !== null ? `${dryPct.toFixed(1)}%` : '--'}`,
    `MID ${midPct !== null ? `${midPct.toFixed(1)}%` : '--'}`,
    `DEV/DTR ${devPct !== null ? `${devPct.toFixed(1)}%` : '--'}`,
    weightPart,
    batch.meta.rating !== null ? `RATING ${batch.meta.rating}/5` : '',
  ]
    .filter(Boolean)
    .join('   |   ');

  outCtx.fillStyle = '#F4F4F5';
  outCtx.font = '700 17px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(line1, 40, 836);

  outCtx.fillStyle = '#38BDF8';
  outCtx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(line2, 40, 872);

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
