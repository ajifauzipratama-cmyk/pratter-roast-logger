import './style.css';
import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import {
  UsbSerial,
  type SerialDeviceInfo,
} from '@leeskies/capacitor-usb-serial';

const APP_VERSION = 'v0.1.0-stage1';

const isAndroidNative =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

let keepAwakeActive = false;

function formatTimestamp(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

function formatHexId(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

function getErrorInfo(err: unknown): { code?: string; message: string } {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown };
    return {
      code: typeof rec.code === 'string' ? rec.code : undefined,
      message:
        typeof rec.message === 'string'
          ? rec.message
          : JSON.stringify(err),
    };
  }
  return { message: String(err) };
}

function getVendorLabel(vendorId: number): string {
  switch (vendorId) {
    case 1027:
      return 'FTDI';
    case 6790:
      return 'WCH CH340/CH341';
    case 4292:
      return 'Silicon Labs CP210x';
    case 1659:
      return 'Prolific PL2303';
    default:
      return 'Unknown / Custom USB-Serial';
  }
}

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Root element #app tidak ditemukan.');
}

const shell = document.createElement('main');
shell.className = 'safe-area-shell mx-auto flex min-h-screen max-w-2xl flex-col gap-5';

// Header
const header = document.createElement('header');
header.className =
  'rounded-lg border border-[#2a323e] bg-[#13171d] p-4 shadow-sm';

const headerTop = document.createElement('div');
headerTop.className = 'flex flex-wrap items-center justify-between gap-2';

const titleWrap = document.createElement('div');
const title = document.createElement('h1');
title.className = 'text-xl font-bold tracking-wide text-zinc-100';
title.textContent = 'Pratter Roast Logger';

const subtitle = document.createElement('p');
subtitle.className = 'mt-0.5 text-xs text-zinc-400';
subtitle.textContent = 'Tahap 1 — Skeleton & Diagnostik USB OTG (READ-ONLY v1)';
titleWrap.append(title, subtitle);

const badgesWrap = document.createElement('div');
badgesWrap.className = 'flex flex-wrap items-center gap-2';

const versionBadge = document.createElement('span');
versionBadge.className =
  'font-mono-tech rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-xs text-zinc-300';
versionBadge.textContent = APP_VERSION;

const platformBadge = document.createElement('span');
platformBadge.className = isAndroidNative
  ? 'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-xs font-semibold text-emerald-300'
  : 'font-mono-tech rounded border border-amber-500/40 bg-amber-950/60 px-2 py-0.5 text-xs font-semibold text-amber-300';
platformBadge.textContent = isAndroidNative ? 'Android Native' : 'Web Preview';

badgesWrap.append(versionBadge, platformBadge);
headerTop.append(titleWrap, badgesWrap);
header.append(headerTop);

// Controls Card
const controlsSection = document.createElement('section');
controlsSection.className =
  'rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

const controlsTitle = document.createElement('h2');
controlsTitle.className =
  'mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400';
controlsTitle.textContent = 'Kontrol Diagnostik';

const buttonRow = document.createElement('div');
buttonRow.className = 'flex flex-wrap gap-3';

const scanBtn = document.createElement('button');
scanBtn.type = 'button';
scanBtn.className =
  'cursor-pointer rounded-md bg-amber-500 px-4 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-amber-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50';
scanBtn.textContent = 'Scan USB Devices';

const keepAwakeBtn = document.createElement('button');
keepAwakeBtn.type = 'button';
keepAwakeBtn.className =
  'cursor-pointer rounded-md border border-zinc-600 bg-[#1a2029] px-3.5 py-2.5 text-sm font-medium text-zinc-100 transition hover:border-amber-500/60 hover:text-amber-300 active:scale-[0.99]';

function updateKeepAwakeButton(): void {
  keepAwakeBtn.textContent = keepAwakeActive
    ? 'Test KeepAwake: ON'
    : 'Test KeepAwake: OFF';
  keepAwakeBtn.className = keepAwakeActive
    ? 'cursor-pointer rounded-md border border-emerald-500/60 bg-emerald-950/60 px-3.5 py-2.5 text-sm font-semibold text-emerald-300 transition hover:bg-emerald-900/60 active:scale-[0.99]'
    : 'cursor-pointer rounded-md border border-zinc-600 bg-[#1a2029] px-3.5 py-2.5 text-sm font-medium text-zinc-100 transition hover:border-amber-500/60 hover:text-amber-300 active:scale-[0.99]';
}
updateKeepAwakeButton();

buttonRow.append(scanBtn, keepAwakeBtn);
controlsSection.append(controlsTitle, buttonRow);

// Notice / Device List Section
const devicesSection = document.createElement('section');
devicesSection.className =
  'rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

const devicesHeader = document.createElement('div');
devicesHeader.className = 'mb-3 flex items-center justify-between gap-2';

const devicesTitle = document.createElement('h2');
devicesTitle.className =
  'text-xs font-semibold uppercase tracking-wider text-zinc-400';
devicesTitle.textContent = 'Perangkat USB Serial Terdeteksi';

const deviceCount = document.createElement('span');
deviceCount.className = 'font-mono-tech text-xs text-zinc-400';
deviceCount.textContent = '0 perangkat';

devicesHeader.append(devicesTitle, deviceCount);

const devicesContainer = document.createElement('div');
devicesContainer.className = 'flex flex-col gap-3';

function showDeviceMessage(
  text: string,
  tone: 'neutral' | 'info' | 'error' = 'neutral',
): void {
  devicesContainer.replaceChildren();
  const box = document.createElement('div');
  const toneClass =
    tone === 'error'
      ? 'border-red-500/40 bg-red-950/40 text-red-200'
      : tone === 'info'
        ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
        : 'border-zinc-800 bg-[#0f1318] text-zinc-400';
  box.className = `rounded-md border p-3 text-sm leading-relaxed ${toneClass}`;
  box.textContent = text;
  devicesContainer.append(box);
}

if (isAndroidNative) {
  showDeviceMessage(
    'Sambungkan adapter USB-to-RS485 melalui kabel OTG, lalu tekan "Scan USB Devices".',
    'neutral',
  );
} else {
  showDeviceMessage(
    'Mode Web Preview: USB Serial OTG hanya aktif di APK Android native. Gunakan tombol "Test KeepAwake" untuk uji plugin web/fallback, atau build APK lewat GitHub Actions untuk uji USB di perangkat Android.',
    'info',
  );
}

devicesSection.append(devicesHeader, devicesContainer);

// Diagnostic Log Panel
const logSection = document.createElement('section');
logSection.className =
  'flex flex-1 flex-col rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

const logHeader = document.createElement('div');
logHeader.className = 'mb-2 flex items-center justify-between gap-2';

const logTitle = document.createElement('h2');
logTitle.className =
  'text-xs font-semibold uppercase tracking-wider text-zinc-400';
logTitle.textContent = 'Log Diagnostik';

const clearLogBtn = document.createElement('button');
clearLogBtn.type = 'button';
clearLogBtn.className =
  'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100';
clearLogBtn.textContent = 'Bersihkan';

logHeader.append(logTitle, clearLogBtn);

const logPanel = document.createElement('pre');
logPanel.className =
  'font-mono-tech max-h-60 min-h-36 flex-1 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-zinc-800 bg-[#090b0e] p-3 text-xs leading-relaxed text-zinc-200';
logPanel.setAttribute('aria-live', 'polite');

logSection.append(logHeader, logPanel);

shell.append(header, controlsSection, devicesSection, logSection);
appRoot.replaceChildren(shell);

function appendLog(message: string): void {
  const line = `[${formatTimestamp()}] ${message}\n`;
  logPanel.textContent += line;
  logPanel.scrollTop = logPanel.scrollHeight;
}

clearLogBtn.addEventListener('click', () => {
  logPanel.textContent = '';
  appendLog('Log dibersihkan.');
});

function createMetaRow(label: string, value: string): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'flex items-baseline justify-between gap-2 text-xs';

  const keyEl = document.createElement('span');
  keyEl.className = 'text-zinc-400';
  keyEl.textContent = label;

  const valEl = document.createElement('span');
  valEl.className = 'font-mono-tech text-right text-zinc-100 break-all';
  valEl.textContent = value;

  row.append(keyEl, valEl);
  return row;
}

function renderDevices(devices: SerialDeviceInfo[]): void {
  deviceCount.textContent = `${devices.length} perangkat`;
  devicesContainer.replaceChildren();

  if (devices.length === 0) {
    showDeviceMessage(
      'Tidak ada perangkat USB-to-Serial yang terdeteksi. Pastikan kabel OTG terpasang dan chip adapter didukung (FTDI, CH340/CH341, CP210x, PL2303).',
      'neutral',
    );
    return;
  }

  for (const device of devices) {
    const card = document.createElement('article');
    card.className =
      'rounded-md border border-zinc-700 bg-[#1a2029] p-3.5 shadow-sm';

    const cardTop = document.createElement('div');
    cardTop.className = 'mb-2.5 flex flex-wrap items-center justify-between gap-2';

    const nameEl = document.createElement('h3');
    nameEl.className = 'font-mono-tech text-sm font-bold text-amber-400';
    nameEl.textContent = device.deviceName || `Device ${device.deviceId}`;

    const permBadge = document.createElement('span');
    permBadge.className = device.hasPermission
      ? 'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-300'
      : 'font-mono-tech rounded border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300';
    permBadge.textContent = device.hasPermission ? 'IZIN: AKTIF' : 'IZIN: BELUM';

    cardTop.append(nameEl, permBadge);

    const meta = document.createElement('div');
    meta.className = 'space-y-1.5 border-t border-zinc-700/80 pt-2.5';
    meta.append(
      createMetaRow('deviceId', device.deviceId),
      createMetaRow(
        'vendorId',
        `${device.vendorId} (${formatHexId(device.vendorId)}) — ${getVendorLabel(device.vendorId)}`,
      ),
      createMetaRow(
        'productId',
        `${device.productId} (${formatHexId(device.productId)})`,
      ),
      createMetaRow('driverType', device.driverType),
      createMetaRow('portCount', String(device.portCount)),
      createMetaRow('serialNumber', device.serialNumber ?? '(null / perlu izin)'),
    );

    const rawDetails = document.createElement('details');
    rawDetails.className = 'mt-2.5';
    const rawSummary = document.createElement('summary');
    rawSummary.className = 'cursor-pointer text-xs text-zinc-400 hover:text-zinc-200';
    rawSummary.textContent = 'Lihat raw JSON';
    const rawPre = document.createElement('pre');
    rawPre.className =
      'font-mono-tech mt-1.5 overflow-x-auto rounded border border-zinc-800 bg-[#0b0d10] p-2 text-[11px] text-zinc-300';
    rawPre.textContent = JSON.stringify(device, null, 2);
    rawDetails.append(rawSummary, rawPre);

    const actionRow = document.createElement('div');
    actionRow.className = 'mt-3 flex items-center gap-2';

    const reqBtn = document.createElement('button');
    reqBtn.type = 'button';
    reqBtn.className =
      'cursor-pointer rounded-md border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50';
    reqBtn.textContent = 'Request Permission';

    reqBtn.addEventListener('click', async () => {
      reqBtn.disabled = true;
      appendLog(`Meminta izin USB untuk deviceId=${device.deviceId}...`);
      try {
        const result = await UsbSerial.requestPermission({
          deviceId: device.deviceId,
        });
        appendLog(
          `requestPermission(${device.deviceId}) => ${JSON.stringify(result)}`,
        );
        if (result.granted) {
          permBadge.className =
            'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-300';
          permBadge.textContent = 'IZIN: AKTIF';
        }
      } catch (err) {
        const info = getErrorInfo(err);
        appendLog(
          `ERROR requestPermission(${device.deviceId}): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        );
      } finally {
        reqBtn.disabled = false;
      }
    });

    actionRow.append(reqBtn);
    card.append(cardTop, meta, rawDetails, actionRow);
    devicesContainer.append(card);
  }
}

scanBtn.addEventListener('click', async () => {
  scanBtn.disabled = true;
  appendLog('Memanggil UsbSerial.listDevices()...');
  try {
    const result = await UsbSerial.listDevices();
    const devices = Array.isArray(result?.devices) ? result.devices : [];
    appendLog(`Scan selesai: ${devices.length} perangkat ditemukan.`);
    renderDevices(devices);
  } catch (err) {
    const info = getErrorInfo(err);
    deviceCount.textContent = '0 perangkat';
    if (info.code === 'UNSUPPORTED_PLATFORM' || !isAndroidNative) {
      showDeviceMessage(
        'Fitur USB Serial OTG hanya tersedia di APK Android native (bukan browser web). Silakan install file app-debug.apk hasil build GitHub Actions pada perangkat Android yang mendukung USB OTG.',
        'info',
      );
      appendLog(
        `Web Preview / platform tidak mendukung USB Serial: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      );
    } else {
      showDeviceMessage(
        `Gagal memindai perangkat USB: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'error',
      );
      appendLog(
        `ERROR listDevices(): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      );
    }
  } finally {
    scanBtn.disabled = false;
  }
});

keepAwakeBtn.addEventListener('click', async () => {
  keepAwakeBtn.disabled = true;
  try {
    if (!keepAwakeActive) {
      await KeepAwake.keepAwake();
      keepAwakeActive = true;
      appendLog('KeepAwake.keepAwake() => aktif (layar tetap menyala).');
    } else {
      await KeepAwake.allowSleep();
      keepAwakeActive = false;
      appendLog('KeepAwake.allowSleep() => nonaktif (layar boleh tidur).');
    }
    updateKeepAwakeButton();
  } catch (err) {
    const info = getErrorInfo(err);
    appendLog(
      `ERROR KeepAwake: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
    );
  } finally {
    keepAwakeBtn.disabled = false;
  }
});

appendLog(
  `Inisialisasi selesai (${APP_VERSION}) | platform=${Capacitor.getPlatform()} | native=${Capacitor.isNativePlatform()}`,
);
