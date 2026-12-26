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
import { calculatePhaseAvgRor, type PhaseAvgRor } from './batchMath.ts';
import type { BatchRecord } from './batchTypes.ts';
import { base64ToBytes } from './binary.ts';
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

export type PngReportTheme = 'light' | 'dark';

export interface ExportResult {
  status: 'shared' | 'downloaded' | 'cancelled';
  filename: string;
}

interface Palette {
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
  bandDry: string;
  bandMid: string;
  bandDev: string;
  barDry: string;
  barMid: string;
  barDev: string;
  eventText: string;
  eventTempText: string;
  leaderLine: string;
  dotStroke: string;
  footerAccent: string;
}

function getPalette(theme: PngReportTheme): Palette {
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
      bandDry: 'rgba(34, 197, 94, 0.08)',
      bandMid: 'rgba(245, 158, 11, 0.09)',
      bandDev: 'rgba(234, 88, 12, 0.11)',
      barDry: '#22C55E',
      barMid: '#F59E0B',
      barDev: '#F97316',
      eventText: '#E4E4E7',
      eventTempText: '#F8FAFC',
      leaderLine: 'rgba(226, 232, 240, 0.68)',
      dotStroke: '#0B0D10',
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
    bandDry: 'rgba(16, 185, 129, 0.08)',
    bandMid: 'rgba(245, 158, 11, 0.09)',
    bandDev: 'rgba(194, 65, 12, 0.09)',
    barDry: '#10B981',
    barMid: '#D97706',
    barDev: '#C2410C',
    eventText: '#334155',
    eventTempText: '#0F172A',
    leaderLine: 'rgba(51, 65, 85, 0.65)',
    dotStroke: '#FFFFFF',
    footerAccent: '#0284C7',
  };
}

function formatShortMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function truncateText(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function createScopeReportPlugin(params: {
  batch: BatchRecord;
  palette: Palette;
  avgRor: PhaseAvgRor;
}): Plugin<'line'> {
  const { batch, palette, avgRor } = params;
  const events = batch.summary.events;
  const findEv = (type: RoastEvent['type']) => events.find((e) => e.type === type);

  const chargeEv = findEv('CHARGE');
  const deEv = findEv('DRY_END');
  const fcEv = findEv('FC_START');
  const dropEv = findEv('DROP');
  const { dryPct, midPct, devPct } = batch.summary.phases;

  return {
    id: 'scopeClassicReport',
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea, scales, width, height } = chart;
      const xScale = scales.x;

      // Solid chart background
      ctx.save();
      ctx.fillStyle = palette.pageBg;
      ctx.fillRect(0, 0, width, height);

      if (!xScale || !chartArea) {
        ctx.restore();
        return;
      }

      const toClampedX = (timeSec: number) =>
        Math.min(
          chartArea.right,
          Math.max(chartArea.left, xScale.getPixelForValue(timeSec / 60)),
        );

      // Soft translucent vertical phase bands
      if (chargeEv && deEv && deEv.timeSec > chargeEv.timeSec) {
        const x1 = toClampedX(chargeEv.timeSec);
        const x2 = toClampedX(deEv.timeSec);
        ctx.fillStyle = palette.bandDry;
        ctx.fillRect(x1, chartArea.top, x2 - x1, chartArea.bottom - chartArea.top);
      }
      if (deEv && fcEv && fcEv.timeSec > deEv.timeSec) {
        const x1 = toClampedX(deEv.timeSec);
        const x2 = toClampedX(fcEv.timeSec);
        ctx.fillStyle = palette.bandMid;
        ctx.fillRect(x1, chartArea.top, x2 - x1, chartArea.bottom - chartArea.top);
      }
      if (fcEv && dropEv && dropEv.timeSec > fcEv.timeSec) {
        const x1 = toClampedX(fcEv.timeSec);
        const x2 = toClampedX(dropEv.timeSec);
        ctx.fillStyle = palette.bandDev;
        ctx.fillRect(x1, chartArea.top, x2 - x1, chartArea.bottom - chartArea.top);
      }

      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      const xScale = scales.x;
      const yScale = scales.y;
      if (!xScale || !yScale || !chartArea) {
        return;
      }

      const toClampedX = (timeSec: number) =>
        Math.min(
          chartArea.right,
          Math.max(chartArea.left, xScale.getPixelForValue(timeSec / 60)),
        );

      ctx.save();

      // 1. Horizontal Phase Bar near top of chartArea aligned to exact X coordinates
      const barY = chartArea.top + 30;
      const barH = 12;
      const segments: Array<{
        start: RoastEvent | undefined;
        end: RoastEvent | undefined;
        color: string;
        pct: number | null;
        ror: number | null;
      }> = [
        { start: chargeEv, end: deEv, color: palette.barDry, pct: dryPct, ror: avgRor.dry },
        { start: deEv, end: fcEv, color: palette.barMid, pct: midPct, ror: avgRor.mid },
        { start: fcEv, end: dropEv, color: palette.barDev, pct: devPct, ror: avgRor.dev },
      ];

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const seg of segments) {
        if (!seg.start || !seg.end || seg.end.timeSec <= seg.start.timeSec) {
          continue;
        }
        const x1 = toClampedX(seg.start.timeSec);
        const x2 = toClampedX(seg.end.timeSec);
        const w = x2 - x1;
        if (w < 6) {
          continue;
        }

        ctx.fillStyle = seg.color;
        ctx.fillRect(x1, barY, w, barH);

        // Segment divider line
        ctx.strokeStyle = palette.pageBg;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x2, barY - 1);
        ctx.lineTo(x2, barY + barH + 1);
        ctx.stroke();

        // Only draw text labels if the segment is wide enough to avoid crowding
        if (w >= 76) {
          const midX = x1 + w / 2;
          const durText = formatShortMmSs(seg.end.timeSec - seg.start.timeSec);
          const pctText = seg.pct !== null ? `  ${seg.pct.toFixed(1)}%` : '';
          ctx.fillStyle = palette.titleText;
          ctx.font = '700 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
          ctx.fillText(`${durText}${pctText}`, midX, barY - 12);

          if (seg.ror !== null && w >= 92) {
            ctx.fillStyle = palette.subText;
            ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
            ctx.fillText(`${seg.ror.toFixed(1)}°C/min`, midX, barY + barH + 13);
          }
        }
      }

      // 2. Inline curve event markers with short diagonal leader line
      const eventDisplayLabel: Record<RoastEvent['type'], string> = {
        CHARGE: 'CHARGE',
        TP: 'TP',
        DRY_END: 'DE',
        FC_START: 'FCs',
        DROP: 'DROP',
      };

      const dotColorByType: Record<RoastEvent['type'], string> = {
        CHARGE: palette.btLine,
        TP: '#8B5CF6',
        DRY_END: palette.barDry,
        FC_START: '#E11D48',
        DROP: palette.barDev,
      };

      for (const ev of events) {
        const rawX = xScale.getPixelForValue(ev.timeSec / 60);
        if (rawX < chartArea.left - 2 || rawX > chartArea.right + 2) {
          continue;
        }
        const rawY = yScale.getPixelForValue(ev.bt);
        const dotX = Math.min(chartArea.right, Math.max(chartArea.left, rawX));
        const dotY = Math.min(chartArea.bottom, Math.max(chartArea.top, rawY));
        const dotColor = dotColorByType[ev.type];
        const autoMark = ev.source === 'auto' ? '*' : '';

        // Subtle vertical guide line from curve down to X axis
        ctx.save();
        ctx.strokeStyle = dotColor;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(dotX, dotY + 6);
        ctx.lineTo(dotX, chartArea.bottom);
        ctx.stroke();
        ctx.restore();

        // Anchor dot on BT curve
        ctx.beginPath();
        ctx.arc(dotX, dotY, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = palette.dotStroke;
        ctx.stroke();

        // Choose diagonal leader direction so temp label stays inside chartArea
        const nearRight = dotX > chartArea.right - 95;
        const nearLeft = dotX < chartArea.left + 85;
        const nearTop = dotY < chartArea.top + 88;
        const dx = ev.type === 'DROP' || nearRight ? -18 : nearLeft ? 18 : ev.type === 'CHARGE' ? 18 : -16;
        const dy = nearTop ? -14 : -26;

        const tempText = `${ev.bt.toFixed(1)}°`;
        ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const tempW = ctx.measureText(tempText).width;
        let tx = dotX + dx;
        let ty = dotY + dy;

        tx = Math.min(
          chartArea.right - tempW / 2 - 6,
          Math.max(chartArea.left + tempW / 2 + 6, tx),
        );
        ty = Math.min(
          chartArea.bottom - 30,
          Math.max(barY + barH + 26, ty),
        );

        // Short diagonal leader line upward to temperature text
        ctx.strokeStyle = palette.leaderLine;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(dotX, dotY - 4);
        ctx.lineTo(tx, ty + 8);
        ctx.stroke();

        ctx.fillStyle = palette.eventTempText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tempText, tx, ty);

        // Event name + time below curve point
        const bottomLabel =
          ev.type === 'CHARGE'
            ? `CHARGE${autoMark}`
            : `${eventDisplayLabel[ev.type]}${autoMark} ${formatShortMmSs(ev.timeSec)}`;
        ctx.font = '700 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const bW = ctx.measureText(bottomLabel).width;
        const bx = Math.min(
          chartArea.right - bW / 2 - 6,
          Math.max(chartArea.left + bW / 2 + 6, dotX),
        );
        const by = Math.min(chartArea.bottom - 12, dotY + 20);

        ctx.fillStyle = palette.eventText;
        ctx.fillText(bottomLabel, bx, by);
      }

      ctx.restore();
    },
  };
}

/**
 * Renders a crisp 1600x900 PNG roast profile report (Scope/Classic style).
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

  const palette = getPalette(theme);
  const avgRor = calculatePhaseAvgRor(batch.summary);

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

  const btData = batch.points.map((p) => ({ x: p.timeSec / 60, y: p.bt }));
  const rorData = batch.points
    .filter((p) => p.ror !== null && p.ror >= 0)
    .map((p) => ({ x: p.timeSec / 60, y: p.ror as number }));
  const etData = batch.points
    .filter((p) => p.et !== null)
    .map((p) => ({ x: p.timeSec / 60, y: p.et as number }));
  const hasEtData = batch.summary.enableEt && etData.length > 0;

  let maxTemp = 230;
  for (const pt of batch.points) {
    if (pt.bt > maxTemp) maxTemp = pt.bt;
    if (hasEtData && pt.et !== null && pt.et > maxTemp) maxTemp = pt.et;
  }
  const yMax = maxTemp > 235 ? 300 : 250;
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
          borderColor: palette.btLine,
          backgroundColor: palette.btLine,
          borderWidth: 3,
          pointRadius: 0,
          tension: 0.2,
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
          parsing: false,
        },
        {
          label: 'ET (°C)',
          data: hasEtData ? etData : [],
          yAxisID: 'y',
          borderColor: palette.etLine,
          backgroundColor: palette.etLine,
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
          hidden: !hasEtData,
          parsing: false,
        },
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
            filter: (item) => !(item.datasetIndex === 2 && !hasEtData),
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
      },
    },
    plugins: [createScopeReportPlugin({ batch, palette, avgRor })],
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

  const evBy = (type: RoastEvent['type']) =>
    batch.summary.events.find((e) => e.type === type);
  const evText = (type: RoastEvent['type'], label: string) => {
    const ev = evBy(type);
    return ev
      ? `${label} ${formatShortMmSs(ev.timeSec)} (${ev.bt.toFixed(1)}°)`
      : `${label} --`;
  };

  const { devPct } = batch.summary.phases;
  const line1 = [
    `TOTAL ${formatMmSs(batch.summary.durationSec)}`,
    evText('CHARGE', 'CHG'),
    evText('TP', 'TP'),
    evText('DRY_END', 'DE'),
    evText('FC_START', 'FC'),
    evText('DROP', 'DROP'),
    `DTR ${devPct !== null ? `${devPct.toFixed(1)}%` : '--'}`,
  ].join('   |   ');

  const weightPart =
    batch.meta.greenWeightG !== null && batch.meta.roastedWeightG !== null
      ? `BERAT ${batch.meta.greenWeightG}→${batch.meta.roastedWeightG}g${
          batch.meta.weightLossPct !== null
            ? ` · ${batch.meta.weightLossPct.toFixed(1)}%`
            : ''
        }`
      : 'BERAT --';

  const line2 = [
    weightPart,
    batch.meta.originProcess ? `ORIGIN ${truncateText(batch.meta.originProcess, 24)}` : '',
    batch.meta.rating !== null ? `RATING ${batch.meta.rating}/5` : '',
    batch.meta.machineProfile ? `MESIN ${truncateText(batch.meta.machineProfile, 26)}` : '',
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
  outCtx.font = '600 15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  outCtx.fillText(line2, 40, footerTop + 66);

  if (notesJoined) {
    outCtx.fillStyle = palette.mutedText;
    outCtx.font = '500 14px system-ui, -apple-system, sans-serif';
    outCtx.fillText(
      `Catatan: ${truncateText(notesJoined, 155)}`,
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
