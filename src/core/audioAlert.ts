import type { AutoEventNotice, RoastSnapshot } from './roastEngine.ts';

function formatMinuteSecond(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m} menit ${s} detik`;
}

export class AudioAlertManager {
  private enabled = true;
  private audioCtx: AudioContext | null = null;

  // Per-session anti-spam milestone guards
  private fcAnnounced = false;
  private fcReminderSpoken = false;
  private warn30Sent = false;
  private warn15Sent = false;
  private dropTargetSent = false;
  private lastAnomalyAlertMs: number | null = null;
  private lastAutoEventId = 0;
  private usbDisconnectAlerted = false;

  constructor(enabled = true) {
    this.enabled = enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * Lazily initializes and resumes AudioContext inside a user gesture handler
   * so Android WebView does not block Web Audio fallback beeps.
   */
  unlock(): void {
    try {
      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) {
        return;
      }
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtxCtor();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => undefined);
      }
    } catch {
      // Ignore if AudioContext is unavailable.
    }
  }

  /**
   * Resets post-FC milestone guards when FC_START is undone.
   * Deliberately keeps `fcReminderSpoken` true so visual reminder pulse can
   * return without spamming TTS/beep repeatedly.
   */
  resetPostFcGuards(): void {
    this.fcAnnounced = false;
    this.warn30Sent = false;
    this.warn15Sent = false;
    this.dropTargetSent = false;
    this.lastAnomalyAlertMs = null;
  }

  resetSession(): void {
    this.resetPostFcGuards();
    this.fcReminderSpoken = false;
    this.lastAutoEventId = 0;
  }

  /**
   * Synchronizes milestone guards after restoring a crashed draft so
   * already-passed alerts/reminders do not replay immediately.
   */
  syncGuardsFromRestoredSnapshot(
    snapshot: RoastSnapshot,
    restoredAutoEventSeq = 0,
  ): void {
    this.lastAutoEventId = Math.max(this.lastAutoEventId, restoredAutoEventSeq);
    const hasFc = snapshot.events.some((e) => e.type === 'FC_START');
    if (hasFc) {
      this.fcAnnounced = true;
      this.fcReminderSpoken = true;
    } else if (snapshot.fcReminderActive) {
      this.fcReminderSpoken = true;
    }

    if (snapshot.dtrTarget) {
      if (snapshot.dtrTarget.remainingSec <= 30) {
        this.warn30Sent = true;
      }
      if (snapshot.dtrTarget.remainingSec <= 15) {
        this.warn15Sent = true;
      }
      if (snapshot.dtrTarget.remainingSec <= 0) {
        this.dropTargetSent = true;
      }
    }

    if (snapshot.anomaly && snapshot.lastTimestampMs !== null) {
      this.lastAnomalyAlertMs = snapshot.lastTimestampMs;
    }
  }

  private playTone(freqHz: number, durationMs: number, volume = 0.16): void {
    try {
      this.unlock();
      if (!this.audioCtx) {
        return;
      }
      const ctx = this.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqHz, ctx.currentTime);
      gain.gain.setValueAtTime(volume, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        ctx.currentTime + durationMs / 1000,
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + durationMs / 1000 + 0.02);
    } catch {
      // Ignore audio failures safely.
    }
  }

  private playChime(kind: 'info' | 'warn' | 'drop' | 'anomaly' | 'auto'): void {
    if (kind === 'info') {
      this.playTone(660, 140, 0.14);
      setTimeout(() => this.playTone(880, 160, 0.14), 150);
    } else if (kind === 'auto') {
      this.playTone(587, 110, 0.12);
      setTimeout(() => this.playTone(880, 130, 0.12), 120);
    } else if (kind === 'warn') {
      this.playTone(784, 120, 0.16);
    } else if (kind === 'drop') {
      this.playTone(880, 140, 0.2);
      setTimeout(() => this.playTone(1046, 160, 0.2), 160);
      setTimeout(() => this.playTone(1318, 220, 0.2), 340);
    } else {
      this.playTone(440, 180, 0.12);
    }
  }

  private speak(
    text: string,
    fallbackChime: 'info' | 'warn' | 'drop' | 'anomaly' | 'auto',
  ): void {
    if (!this.enabled) {
      return;
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.playChime(fallbackChime);
      return;
    }

    try {
      const synth = window.speechSynthesis;
      const voices = synth.getVoices?.() ?? [];
      const idVoice = voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith('id-id') ||
          v.lang.toLowerCase() === 'id',
      );
      const enVoice = voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith('en-us') ||
          v.lang.toLowerCase().startsWith('en'),
      );

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = idVoice ?? enVoice ?? null;
      utterance.lang = idVoice ? idVoice.lang : enVoice ? enVoice.lang : 'id-ID';
      utterance.rate = 1.05;
      utterance.onerror = () => {
        this.playChime(fallbackChime);
      };

      if (fallbackChime === 'drop' || fallbackChime === 'warn' || fallbackChime === 'auto') {
        this.playChime(fallbackChime);
      }

      synth.cancel();
      synth.speak(utterance);
    } catch {
      this.playChime(fallbackChime);
    }
  }

  notifyFcStart(targetDropTimeSec: number): void {
    if (!this.enabled || this.fcAnnounced) {
      return;
    }
    this.fcAnnounced = true;
    this.speak(
      `First crack tercatat. Target drop pada ${formatMinuteSecond(targetDropTimeSec)}.`,
      'info',
    );
  }

  notifyFcReminder(): void {
    if (!this.enabled || this.fcReminderSpoken) {
      return;
    }
    this.fcReminderSpoken = true;
    this.speak('Sudah First Crack?', 'warn');
  }

  notifyAutoEvent(event: AutoEventNotice): void {
    if (!this.enabled || event.id <= this.lastAutoEventId) {
      return;
    }
    this.lastAutoEventId = event.id;

    switch (event.type) {
      case 'CHARGE':
        this.speak('Auto charge terdeteksi.', 'auto');
        break;
      case 'DRY_END':
        this.speak('Auto dry end tercatat.', 'auto');
        break;
      case 'FC_START':
        this.fcAnnounced = true;
        this.speak('Auto first crack tercatat.', 'auto');
        break;
      case 'DROP':
        this.speak('Auto drop tercatat.', 'drop');
        break;
      case 'COOL_END':
        this.speak('Pendinginan selesai. Sesi berakhir.', 'info');
        break;
    }
  }

  /**
   * Evaluates milestones, reminders, auto-events & anomalies using reading timestamp (nowMs),
   * never Date.now(), so 5x/10x mock speeds respect real cooldown windows.
   */
  checkSnapshot(snapshot: RoastSnapshot, nowMs: number): void {
    if (!this.enabled) {
      return;
    }

    if (snapshot.lastAutoEvent) {
      this.notifyAutoEvent(snapshot.lastAutoEvent);
    }

    if (snapshot.fcReminderTriggeredThisSample) {
      this.notifyFcReminder();
    }

    if (snapshot.state !== 'ROASTING') {
      return;
    }

    const dtr = snapshot.dtrTarget;
    if (dtr) {
      if (!this.fcAnnounced) {
        this.notifyFcStart(dtr.targetDropTimeSec);
      }

      if (dtr.remainingSec <= 30 && dtr.remainingSec > 15 && !this.warn30Sent) {
        this.warn30Sent = true;
        this.speak('Tiga puluh detik menuju target drop.', 'warn');
      }

      if (dtr.remainingSec <= 15 && dtr.remainingSec > 0 && !this.warn15Sent) {
        this.warn15Sent = true;
        this.speak('Lima belas detik menuju target drop.', 'warn');
      }

      if (dtr.remainingSec <= 0 && !this.dropTargetSent) {
        this.dropTargetSent = true;
        this.speak('Target drop tercapai.', 'drop');
      }
    }

    if (snapshot.anomaly) {
      const cooledDown =
        this.lastAnomalyAlertMs === null ||
        nowMs - this.lastAnomalyAlertMs >= 30_000;
      if (cooledDown) {
        this.lastAnomalyAlertMs = nowMs;
        this.playChime('anomaly');
      }
    }
  }

  notifyUsbDisconnected(): void {
    if (!this.enabled || this.usbDisconnectAlerted) {
      return;
    }
    this.usbDisconnectAlerted = true;
    this.speak('Koneksi USB terputus.', 'warn');
  }

  resetUsbDisconnectAlert(): void {
    this.usbDisconnectAlerted = false;
  }

  testAudio(): void {
    this.unlock();
    const prev = this.enabled;
    this.enabled = true;
    this.playChime('info');
    this.speak('Tes audio Roast Studio aktif.', 'info');
    this.enabled = prev;
  }
}
