import type { Plugin } from 'chart.js';
import {
  calculatePhaseAvgRor,
  calculatePhaseDurations,
} from '../core/batchMath.ts';
import type {
  ModulatorEvent,
  PhaseMetrics,
  RoastEvent,
} from '../core/roastEngine.ts';

export type ScopeChartTheme = 'dark' | 'light';
export type ScopeChartMode = 'live' | 'export';

export interface ScopeProjectionLabel {
  timeSec: number;
  bt: number;
  text: string;
}

export interface ChartScopePluginState {
  theme: ScopeChartTheme;
  mode: ScopeChartMode;
  events: RoastEvent[];
  phases: PhaseMetrics;
  elapsedSec: number;
  isLiveRoasting: boolean;
  currentPoint: { timeSec: number; bt: number } | null;
  projectionEndLabel: ScopeProjectionLabel | null;
  referenceEvents?: RoastEvent[];
  modulators?: ModulatorEvent[];
  fillBackground?: boolean;
}

interface ScopePalette {
  pageBg: string;
  bandDry: string;
  bandMid: string;
  bandDev: string;
  barDry: string;
  barMid: string;
  barDev: string;
  barDivider: string;
  titleText: string;
  subText: string;
  eventText: string;
  eventTempText: string;
  leaderLine: string;
  dotStroke: string;
  chargeDot: string;
  tpDot: string;
  deDot: string;
  fcDot: string;
  dropDot: string;
  projBg: string;
  projAccent: string;
}

function getScopePalette(theme: ScopeChartTheme): ScopePalette {
  if (theme === 'dark') {
    return {
      pageBg: '#0B0D10',
      bandDry: 'rgba(34, 197, 94, 0.08)',
      bandMid: 'rgba(245, 158, 11, 0.09)',
      bandDev: 'rgba(234, 88, 12, 0.11)',
      barDry: '#22C55E',
      barMid: '#F59E0B',
      barDev: '#F97316',
      barDivider: '#0B0D10',
      titleText: '#F4F4F5',
      subText: '#CBD5E1',
      eventText: '#E4E4E7',
      eventTempText: '#F8FAFC',
      leaderLine: 'rgba(226, 232, 240, 0.68)',
      dotStroke: '#0B0D10',
      chargeDot: '#38BDF8',
      tpDot: '#A78BFA',
      deDot: '#22C55E',
      fcDot: '#FB7185',
      dropDot: '#F97316',
      projBg: 'rgba(11, 13, 16, 0.90)',
      projAccent: '#FBBF24',
    };
  }

  return {
    pageBg: '#FFFFFF',
    bandDry: 'rgba(16, 185, 129, 0.08)',
    bandMid: 'rgba(245, 158, 11, 0.09)',
    bandDev: 'rgba(194, 65, 12, 0.09)',
    barDry: '#10B981',
    barMid: '#D97706',
    barDev: '#C2410C',
    barDivider: '#FFFFFF',
    titleText: '#0F172A',
    subText: '#334155',
    eventText: '#334155',
    eventTempText: '#0F172A',
    leaderLine: 'rgba(51, 65, 85, 0.65)',
    dotStroke: '#FFFFFF',
    chargeDot: '#0284C7',
    tpDot: '#7C3AED',
    deDot: '#10B981',
    fcDot: '#E11D48',
    dropDot: '#C2410C',
    projBg: 'rgba(255, 255, 255, 0.94)',
    projAccent: '#B45309',
  };
}

function formatShortMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Shared Scope/Classic Chart.js plugin written cleanly from scratch.
 * Supports both live tablet canvas (`mode: 'live'`) and 1600x900 PNG export (`mode: 'export'`).
 * - Draws soft translucent phase bands in `beforeDatasetsDraw`.
 * - Stops phase bands & DEV bar strictly at `DROP.timeSec` once `DROP` is recorded.
 * - Clips drawing cleanly inside `chartArea` so nothing overflows the plot frame.
 */
export function createChartScopePlugin(
  state: ChartScopePluginState,
): Plugin<'line'> {
  return {
    id: 'roastStudioChartScope',
    beforeDraw(chart) {
      if (!state.fillBackground) {
        return;
      }
      const { ctx, width, height } = chart;
      const palette = getScopePalette(state.theme);
      ctx.save();
      ctx.fillStyle = palette.pageBg;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    },
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      const palette = getScopePalette(state.theme);

      const xScale = scales.x;
      if (!xScale || !chartArea) {
        return;
      }

      const hasRefMarkers =
        state.mode === 'live' &&
        Array.isArray(state.referenceEvents) &&
        state.referenceEvents.length > 0;
      if (state.events.length === 0 && !hasRefMarkers) {
        return;
      }

      const findEv = (type: RoastEvent['type']) =>
        state.events.find((e) => e.type === type);
      const chargeEv = findEv('CHARGE');
      const deEv = findEv('DRY_END');
      const fcEv = findEv('FC_START');
      const dropEv = findEv('DROP');

      // Stop phase bands strictly at DROP.timeSec once DROP is recorded
      const activeEndSec = dropEv
        ? dropEv.timeSec
        : state.isLiveRoasting
          ? state.elapsedSec
          : null;

      const toX = (timeSec: number) => xScale.getPixelForValue(timeSec / 60);

      ctx.save();
      ctx.beginPath();
      ctx.rect(
        chartArea.left,
        chartArea.top,
        chartArea.right - chartArea.left,
        chartArea.bottom - chartArea.top,
      );
      ctx.clip();

      const areaH = chartArea.bottom - chartArea.top;

      // Drying band: CHARGE -> DE (or activeEndSec)
      const dryEndSec = deEv ? deEv.timeSec : activeEndSec;
      if (chargeEv && dryEndSec !== null && dryEndSec > chargeEv.timeSec) {
        const x1 = toX(chargeEv.timeSec);
        const x2 = toX(dryEndSec);
        ctx.fillStyle = palette.bandDry;
        ctx.fillRect(x1, chartArea.top, x2 - x1, areaH);
      }

      // Maillard band: DE -> FC (or activeEndSec)
      const midEndSec = fcEv ? fcEv.timeSec : activeEndSec;
      if (deEv && midEndSec !== null && midEndSec > deEv.timeSec) {
        const x1 = toX(deEv.timeSec);
        const x2 = toX(midEndSec);
        ctx.fillStyle = palette.bandMid;
        ctx.fillRect(x1, chartArea.top, x2 - x1, areaH);
      }

      // Development band: FC -> DROP (or activeEndSec when not dropped yet)
      const devEndSec = dropEv ? dropEv.timeSec : activeEndSec;
      if (fcEv && devEndSec !== null && devEndSec > fcEv.timeSec) {
        const x1 = toX(fcEv.timeSec);
        const x2 = toX(devEndSec);
        ctx.fillStyle = palette.bandDev;
        ctx.fillRect(x1, chartArea.top, x2 - x1, areaH);
      }

      // Subtle reference event vertical markers (live mode only, clipped to chartArea)
      if (hasRefMarkers && state.referenceEvents) {
        const refTagMap: Partial<Record<RoastEvent['type'], string>> = {
          DRY_END: 'rDE',
          FC_START: 'rFC',
          DROP: 'rDR',
        };
        const refColorMap: Partial<Record<RoastEvent['type'], string>> = {
          DRY_END: palette.deDot,
          FC_START: palette.fcDot,
          DROP: palette.dropDot,
        };
        ctx.save();
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        for (const rev of state.referenceEvents) {
          const tag = refTagMap[rev.type];
          const color = refColorMap[rev.type];
          if (!tag || !color) {
            continue;
          }
          const rx = toX(rev.timeSec);
          if (rx < chartArea.left || rx > chartArea.right) {
            continue;
          }
          ctx.strokeStyle = color;
          ctx.globalAlpha = state.theme === 'dark' ? 0.24 : 0.28;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(rx, chartArea.top);
          ctx.lineTo(rx, chartArea.bottom);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.globalAlpha = state.theme === 'dark' ? 0.48 : 0.55;
          ctx.beginPath();
          ctx.arc(rx, chartArea.bottom - 3, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillText(tag, rx, chartArea.bottom - 8);
        }
        ctx.restore();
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

      const palette = getScopePalette(state.theme);
      const isExport = state.mode === 'export';
      const fontFamily =
        'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

      // Proportional sizing between compact live tablet canvas and 1600x900 PNG export
      const barH = isExport ? 12 : 8;
      const durFontSize = isExport ? 13 : 10;
      const rorFontSize = isExport ? 12 : 9.5;
      const tempFontSize = isExport ? 14 : 11;
      const subFontSize = isExport ? 12 : 9.5;
      const dotRadius = isExport ? 5.5 : 4;
      const edgeMarginX = isExport ? 92 : 66;
      const leaderDx = isExport ? 18 : 14;
      const leaderDy = isExport ? 26 : 18;
      const barOffsetFromTop = Math.max(
        isExport ? 32 : 20,
        Math.round((chartArea.bottom - chartArea.top) * 0.085),
      );
      const barY = chartArea.top + barOffsetFromTop;
      const barLabelTopY = barY - (isExport ? 12 : 9);
      const barLabelBottomY = barY + barH + (isExport ? 13 : 10);
      const safeTempTopY = barLabelBottomY + (isExport ? 18 : 14);

      const findEv = (type: RoastEvent['type']) =>
        state.events.find((e) => e.type === type);
      const chargeEv = findEv('CHARGE');
      const deEv = findEv('DRY_END');
      const fcEv = findEv('FC_START');
      const dropEv = findEv('DROP');

      const activeEndSec = dropEv
        ? dropEv.timeSec
        : state.isLiveRoasting
          ? state.elapsedSec
          : null;

      const allowLiveCurrent = state.isLiveRoasting && !dropEv;
      const durations = calculatePhaseDurations(
        { events: state.events },
        allowLiveCurrent ? state.elapsedSec : undefined,
      );
      const avgRor = calculatePhaseAvgRor(
        { events: state.events },
        allowLiveCurrent && state.currentPoint ? state.currentPoint : undefined,
      );

      const toX = (timeSec: number) => xScale.getPixelForValue(timeSec / 60);

      ctx.save();
      ctx.beginPath();
      ctx.rect(
        chartArea.left,
        chartArea.top,
        chartArea.right - chartArea.left,
        chartArea.bottom - chartArea.top,
      );
      ctx.clip();

      // 1. Horizontal Phase Bar aligned precisely to exact X phase coordinates
      if (chargeEv) {
        const totalForPct = dropEv
          ? dropEv.timeSec - chargeEv.timeSec
          : activeEndSec !== null
            ? activeEndSec - chargeEv.timeSec
            : 0;

        const segments: Array<{
          key: 'dry' | 'mid' | 'dev';
          startSec: number | null;
          endSec: number | null;
          isActiveUnclosed: boolean;
          color: string;
          pct: number | null;
          deltaSec: number | null;
          ror: number | null;
        }> = [
          {
            key: 'dry',
            startSec: chargeEv.timeSec,
            endSec: deEv ? deEv.timeSec : activeEndSec,
            isActiveUnclosed: !deEv && allowLiveCurrent,
            color: palette.barDry,
            pct:
              state.phases.dryPct ??
              (durations.drySec !== null && totalForPct > 0
                ? Math.round((durations.drySec / totalForPct) * 1000) / 10
                : null),
            deltaSec: durations.drySec,
            ror: avgRor.dry,
          },
          {
            key: 'mid',
            startSec: deEv ? deEv.timeSec : null,
            endSec: deEv ? (fcEv ? fcEv.timeSec : activeEndSec) : null,
            isActiveUnclosed: Boolean(deEv) && !fcEv && allowLiveCurrent,
            color: palette.barMid,
            pct:
              state.phases.midPct ??
              (durations.midSec !== null && totalForPct > 0
                ? Math.round((durations.midSec / totalForPct) * 1000) / 10
                : null),
            deltaSec: durations.midSec,
            ror: avgRor.mid,
          },
          {
            key: 'dev',
            startSec: fcEv ? fcEv.timeSec : null,
            endSec: fcEv ? (dropEv ? dropEv.timeSec : activeEndSec) : null,
            isActiveUnclosed: Boolean(fcEv) && !dropEv && allowLiveCurrent,
            color: palette.barDev,
            pct:
              state.phases.devPct ??
              (durations.devSec !== null && totalForPct > 0
                ? Math.round((durations.devSec / totalForPct) * 1000) / 10
                : null),
            deltaSec: durations.devSec,
            ror: avgRor.dev,
          },
        ];

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (const seg of segments) {
          if (
            seg.startSec === null ||
            seg.endSec === null ||
            seg.endSec <= seg.startSec
          ) {
            continue;
          }
          const x1 = toX(seg.startSec);
          const x2 = toX(seg.endSec);
          const clampedX1 = Math.max(chartArea.left, x1);
          const clampedX2 = Math.min(chartArea.right, x2);
          const w = clampedX2 - clampedX1;
          if (w < 4) {
            continue;
          }

          ctx.fillStyle = seg.color;
          ctx.fillRect(clampedX1, barY, w, barH);

          // Crisp divider line between phase segments
          ctx.strokeStyle = palette.barDivider;
          ctx.lineWidth = isExport ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(clampedX2, barY - 1);
          ctx.lineTo(clampedX2, barY + barH + 1);
          ctx.stroke();

          const midX = clampedX1 + w / 2;

          // Above bar: delta duration + % (guard width >= 75px)
          if (w >= 75 && seg.deltaSec !== null) {
            const durText = formatShortMmSs(seg.deltaSec);
            const pctText = seg.pct !== null ? `  ${seg.pct.toFixed(1)}%` : '';
            ctx.fillStyle = palette.titleText;
            ctx.font = `700 ${durFontSize}px ${fontFamily}`;
            const label = `${durText}${pctText}`;
            const lw = ctx.measureText(label).width;
            const lx = Math.min(
              chartArea.right - lw / 2 - 3,
              Math.max(chartArea.left + lw / 2 + 3, midX),
            );
            ctx.fillText(label, lx, barLabelTopY);
          }

          // Below bar: avg RoR (guard width >= 65px; active live phase requires delta >= 5s)
          const rorDurationOk =
            !seg.isActiveUnclosed ||
            (seg.deltaSec !== null && seg.deltaSec >= 5);
          if (w >= 65 && seg.ror !== null && rorDurationOk) {
            let rorLabel = `${seg.ror.toFixed(1)}°C/min`;
            if (
              seg.key === 'dry' &&
              durations.tpToDeSec !== null &&
              w >= 150
            ) {
              rorLabel = `TP→DE ${formatShortMmSs(durations.tpToDeSec)} · ${seg.ror.toFixed(1)}°C/min`;
            }
            ctx.fillStyle = palette.subText;
            ctx.font = `600 ${rorFontSize}px ${fontFamily}`;
            const rw = ctx.measureText(rorLabel).width;
            const rx = Math.min(
              chartArea.right - rw / 2 - 3,
              Math.max(chartArea.left + rw / 2 + 3, midX),
            );
            ctx.fillText(rorLabel, rx, barLabelBottomY);
          }
        }
      }

      // 2. Inline Event Markers with Short Diagonal Leader Line directly on BT curve
      const eventDisplayLabel: Record<RoastEvent['type'], string> = {
        CHARGE: 'CHARGE',
        TP: 'TP',
        DRY_END: 'DE',
        FC_START: 'FCs',
        DROP: 'DROP',
      };

      const dotColorByType: Record<RoastEvent['type'], string> = {
        CHARGE: palette.chargeDot,
        TP: palette.tpDot,
        DRY_END: palette.deDot,
        FC_START: palette.fcDot,
        DROP: palette.dropDot,
      };

      for (const ev of state.events) {
        const rawX = toX(ev.timeSec);
        if (rawX < chartArea.left - 2 || rawX > chartArea.right + 2) {
          continue;
        }
        const rawY = yScale.getPixelForValue(ev.bt);
        const dotX = Math.min(chartArea.right, Math.max(chartArea.left, rawX));
        const dotY = Math.min(chartArea.bottom, Math.max(chartArea.top, rawY));
        const dotColor = dotColorByType[ev.type];
        const autoMark = ev.source === 'auto' ? '*' : '';

        // Subtle dashed vertical guide from curve down to X axis
        ctx.save();
        ctx.strokeStyle = dotColor;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = isExport ? 1.2 : 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(dotX, dotY + dotRadius + 1);
        ctx.lineTo(dotX, chartArea.bottom);
        ctx.stroke();
        ctx.restore();

        // Anchor dot on BT curve
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.lineWidth = isExport ? 2 : 1.5;
        ctx.strokeStyle = palette.dotStroke;
        ctx.stroke();

        // Diagonal leader direction: slant RIGHT near left edge (CHARGE), LEFT near right edge (DROP)
        const nearLeft = ev.type === 'CHARGE' || dotX < chartArea.left + edgeMarginX;
        const nearRight = ev.type === 'DROP' || dotX > chartArea.right - edgeMarginX;
        const dx = nearLeft ? leaderDx : nearRight ? -leaderDx : -leaderDx;
        const dy = -leaderDy;

        const tempText = `${ev.bt.toFixed(1)}°`;
        ctx.font = `700 ${tempFontSize}px ${fontFamily}`;
        const tempW = ctx.measureText(tempText).width;

        const tx = Math.min(
          chartArea.right - tempW / 2 - 5,
          Math.max(chartArea.left + tempW / 2 + 5, dotX + dx),
        );
        const ty = Math.min(
          chartArea.bottom - (isExport ? 28 : 22),
          Math.max(safeTempTopY, dotY + dy),
        );

        const drawHaloText = (
          text: string,
          x: number,
          y: number,
          fillStyle: string,
        ): void => {
          ctx.save();
          ctx.strokeStyle = palette.pageBg;
          ctx.lineWidth = isExport ? 4.5 : 3.2;
          ctx.lineJoin = 'round';
          ctx.miterLimit = 2;
          ctx.strokeText(text, x, y);
          ctx.restore();
          ctx.fillStyle = fillStyle;
          ctx.fillText(text, x, y);
        };

        // Short diagonal leader line upward to temperature readout
        ctx.strokeStyle = palette.leaderLine;
        ctx.lineWidth = isExport ? 1.3 : 1;
        ctx.beginPath();
        ctx.moveTo(dotX, dotY - dotRadius);
        ctx.lineTo(tx, ty + (isExport ? 7 : 6));
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawHaloText(tempText, tx, ty, palette.eventTempText);

        // Event name + cumulative timestamp below dot
        // Offset CHARGE* right (away from steep drop) and DROP* left (away from vertical drop line / cooling tail)
        const bottomLabel =
          ev.type === 'CHARGE'
            ? `CHARGE${autoMark}`
            : `${eventDisplayLabel[ev.type]}${autoMark} ${formatShortMmSs(ev.timeSec)}`;
        ctx.font = `700 ${subFontSize}px ${fontFamily}`;
        const bw = ctx.measureText(bottomLabel).width;
        const baseBx =
          ev.type === 'CHARGE'
            ? dotX + (isExport ? 30 : 24)
            : ev.type === 'DROP'
              ? dotX - (isExport ? 34 : 26)
              : dotX;
        const bx = Math.min(
          chartArea.right - bw / 2 - 5,
          Math.max(chartArea.left + bw / 2 + 5, baseBx),
        );
        const by = Math.min(
          chartArea.bottom - (isExport ? 11 : 9),
          dotY + (isExport ? 19 : 15),
        );

        drawHaloText(bottomLabel, bx, by, palette.eventText);
      }

      // 3. Optional static projection endpoint label (~04:05 / ~08:07) for live mode
      if (state.projectionEndLabel) {
        const proj = state.projectionEndLabel;
        const rawX = toX(proj.timeSec);
        const rawY = yScale.getPixelForValue(proj.bt);
        if (rawX >= chartArea.left && rawX <= chartArea.right + 4) {
          ctx.font = `700 ${subFontSize}px ${fontFamily}`;
          const text = proj.text;
          const pillW = ctx.measureText(text).width + (isExport ? 14 : 10);
          const pillH = isExport ? 22 : 17;
          const pillX = Math.min(
            chartArea.right - pillW / 2 - 4,
            Math.max(chartArea.left + pillW / 2 + 4, rawX),
          );
          const pillY = Math.min(
            chartArea.bottom - pillH / 2 - 4,
            Math.max(safeTempTopY, rawY - (isExport ? 18 : 14)),
          );

          ctx.fillStyle = palette.projBg;
          ctx.strokeStyle = palette.projAccent;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(pillX - pillW / 2, pillY - pillH / 2, pillW, pillH, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = palette.projAccent;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, pillX, pillY + 0.5);
        }
      }

      // 4. Optional mini modulator step-change labels (G60, A50, D40) on yMod scale
      const yModScale = scales.yMod;
      if (yModScale && Array.isArray(state.modulators) && state.modulators.length > 0) {
        const isDark = state.theme === 'dark';
        const modMeta: Record<
          ModulatorEvent['channel'],
          { prefix: string; color: string; defaultNudgeY: number }
        > = {
          gas: {
            prefix: 'G',
            color: isDark ? '#FDBA74' : '#EA580C',
            defaultNudgeY: -9,
          },
          airflow: {
            prefix: 'A',
            color: isDark ? '#67E8F9' : '#0891B2',
            defaultNudgeY: -9,
          },
          drum: {
            prefix: 'D',
            color: isDark ? '#C4B5FD' : '#7C3AED',
            defaultNudgeY: -9,
          },
        };
        const minDxPerChannel = 38;
        const lastXByChannel: Record<ModulatorEvent['channel'], number> = {
          gas: Number.NEGATIVE_INFINITY,
          airflow: Number.NEGATIVE_INFINITY,
          drum: Number.NEGATIVE_INFINITY,
        };
        const placedBoxes: Array<{ x: number; y: number }> = [];
        const sortedMods = [...state.modulators].sort(
          (a, b) => a.timeSec - b.timeSec,
        );
        const modEndLimit = dropEv ? dropEv.timeSec : Number.POSITIVE_INFINITY;

        ctx.font = `700 ${isExport ? 11 : 9.5}px ${fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (const m of sortedMods) {
          if (
            !Number.isFinite(m.timeSec) ||
            !Number.isFinite(m.value) ||
            m.timeSec > modEndLimit
          ) {
            continue;
          }
          const meta = modMeta[m.channel];
          if (!meta) {
            continue;
          }
          const mx = toX(m.timeSec);
          if (mx < chartArea.left || mx > chartArea.right) {
            continue;
          }
          // Per-channel >= 38px horizontal spacing guard so simultaneous Gas/Airflow changes stay visible
          if (mx - lastXByChannel[m.channel] < minDxPerChannel) {
            continue;
          }
          lastXByChannel[m.channel] = mx;

          const baseY = yModScale.getPixelForValue(m.value);
          let labelY = baseY + meta.defaultNudgeY;

          // Subtle vertical nudge if another channel's label sits nearby at this X/Y
          for (let tries = 0; tries < 3; tries += 1) {
            const collides = placedBoxes.some(
              (b) => Math.abs(b.x - mx) < 32 && Math.abs(b.y - labelY) < 12,
            );
            if (!collides) {
              break;
            }
            labelY -= 12;
          }

          const valText = Number.isInteger(m.value)
            ? String(m.value)
            : m.value.toFixed(1);
          const lbl = `${meta.prefix}${valText}`;
          const halfW = ctx.measureText(lbl).width / 2 + 2;
          const clampedX = Math.min(
            chartArea.right - halfW,
            Math.max(chartArea.left + halfW, mx),
          );
          const clampedY = Math.min(
            chartArea.bottom - 7,
            Math.max(chartArea.top + 8, labelY),
          );

          placedBoxes.push({ x: clampedX, y: clampedY });

          // Soft pill backing for readability against curves
          ctx.fillStyle = isDark
            ? 'rgba(11, 13, 16, 0.72)'
            : 'rgba(255, 255, 255, 0.80)';
          const pw = halfW * 2;
          ctx.fillRect(clampedX - halfW, clampedY - 6, pw, 12);

          ctx.fillStyle = meta.color;
          ctx.fillText(lbl, clampedX, clampedY);
        }
      }

      ctx.restore();
    },
  };
}
