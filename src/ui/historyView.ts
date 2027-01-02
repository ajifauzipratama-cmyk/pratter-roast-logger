import type { BatchListItem } from '../core/batchTypes.ts';
import { formatMmSs } from '../core/exportFormatters.ts';

export interface HistoryViewHandlers {
  onBackToLogger: () => void;
  onSelectBatch: (id: string) => void;
  onSetReference: (id: string) => void;
  onClearReference: () => void;
  onBackupAllJson: () => void;
  onRestoreBackupFile: (file: File) => void;
  onImportAlogFile: (file: File) => void;
  onCompareBatches: (ids: string[]) => void;
}

export interface HistoryViewController {
  setBatches: (items: BatchListItem[]) => void;
  setActiveReferenceId: (id: string | null) => void;
  showMessage: (text: string, tone?: 'info' | 'error') => void;
}

export function createHistoryView(
  root: HTMLElement,
  handlers: HistoryViewHandlers,
): HistoryViewController {
  let allItems: BatchListItem[] = [];
  let activeReferenceId: string | null = null;
  let searchTerm = '';
  let compareMode = false;
  let selectedIds: string[] = [];

  const shell = document.createElement('main');
  shell.className =
    'safe-area-shell mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-4';

  // Header
  const header = document.createElement('header');
  header.className =
    'theme-panel flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 shadow-sm';

  const leftHead = document.createElement('div');
  leftHead.className = 'flex flex-wrap items-center gap-3';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className =
    'cursor-pointer rounded-md border border-sky-500/60 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-400 transition hover:bg-sky-500/25';
  backBtn.textContent = '← Kembali ke Logger';
  backBtn.addEventListener('click', () => handlers.onBackToLogger());

  const titleWrap = document.createElement('div');
  const titleRow = document.createElement('div');
  titleRow.className = 'flex items-center gap-2';
  const title = document.createElement('h1');
  title.className = 'text-lg font-bold';
  title.textContent = 'Riwayat Batch';
  const countBadge = document.createElement('span');
  countBadge.className =
    'font-mono-tech theme-elevated rounded border px-2 py-0.5 text-xs font-bold';
  countBadge.textContent = '0';
  titleRow.append(title, countBadge);
  const sub = document.createElement('p');
  sub.className = 'theme-text-muted text-xs';
  sub.textContent = 'Tersimpan secara lokal di perangkat (IndexedDB offline).';
  titleWrap.append(titleRow, sub);
  leftHead.append(backBtn, titleWrap);

  const rightHead = document.createElement('div');
  rightHead.className = 'flex flex-wrap items-center gap-2';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Cari kode, bean, origin...';
  searchInput.className =
    'theme-inset w-56 rounded-md border px-3 py-1.5 text-sm focus:border-amber-500 focus:outline-none';
  searchInput.addEventListener('input', () => {
    searchTerm = searchInput.value.trim().toLowerCase();
    renderList();
  });

  const compareToggleBtn = document.createElement('button');
  compareToggleBtn.type = 'button';
  compareToggleBtn.className =
    'cursor-pointer rounded-md border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-400 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40';
  compareToggleBtn.textContent = 'Bandingkan';
  compareToggleBtn.addEventListener('click', () => {
    if (allItems.length < 2) return;
    compareMode = !compareMode;
    selectedIds = [];
    renderList();
  });

  const backupBtn = document.createElement('button');
  backupBtn.type = 'button';
  backupBtn.className =
    'cursor-pointer rounded-md border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-400 transition hover:bg-amber-500/25';
  backupBtn.textContent = 'Backup Semua (JSON)';
  backupBtn.addEventListener('click', () => handlers.onBackupAllJson());

  const restoreFileInput = document.createElement('input');
  restoreFileInput.type = 'file';
  restoreFileInput.accept = '.json,application/json,text/plain';
  restoreFileInput.className = 'hidden';
  restoreFileInput.addEventListener('change', () => {
    const file = restoreFileInput.files?.[0];
    restoreFileInput.value = '';
    if (file) {
      handlers.onRestoreBackupFile(file);
    }
  });

  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className =
    'cursor-pointer rounded-md border border-cyan-500/60 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-400 transition hover:bg-cyan-500/25';
  restoreBtn.textContent = 'Restore (JSON)';
  restoreBtn.addEventListener('click', () => {
    restoreFileInput.click();
  });

  // Omit strict MIME accept so Android WebView file pickers keep `.alog` files selectable.
  const alogFileInput = document.createElement('input');
  alogFileInput.type = 'file';
  alogFileInput.className = 'hidden';
  alogFileInput.addEventListener('change', () => {
    const file = alogFileInput.files?.[0];
    alogFileInput.value = '';
    if (file) {
      handlers.onImportAlogFile(file);
    }
  });

  const importAlogBtn = document.createElement('button');
  importAlogBtn.type = 'button';
  importAlogBtn.title = 'Format profil .alog';
  importAlogBtn.className =
    'cursor-pointer rounded-md border border-indigo-400/60 bg-indigo-500/15 px-3 py-1.5 text-xs font-bold text-indigo-300 transition hover:bg-indigo-500/25';
  importAlogBtn.textContent = 'Import .alog';
  importAlogBtn.addEventListener('click', () => {
    alogFileInput.click();
  });

  rightHead.append(
    searchInput,
    compareToggleBtn,
    backupBtn,
    restoreBtn,
    importAlogBtn,
    restoreFileInput,
    alogFileInput,
  );
  header.append(leftHead, rightHead);

  // Compare action bar (visible only when compareMode === true)
  const compareBar = document.createElement('div');
  compareBar.className =
    'theme-panel hidden flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/60 px-4 py-2.5 text-xs';

  const compareInfo = document.createElement('span');
  compareInfo.className = 'font-medium text-emerald-300';
  compareInfo.textContent = 'Pilih 2–3 batch untuk dibandingkan (0/3).';

  const compareActions = document.createElement('div');
  compareActions.className = 'flex items-center gap-2';

  const compareConfirmBtn = document.createElement('button');
  compareConfirmBtn.type = 'button';
  compareConfirmBtn.disabled = true;
  compareConfirmBtn.className =
    'font-mono-tech cursor-pointer rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-bold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40';
  compareConfirmBtn.textContent = 'Bandingkan (0/3)';
  compareConfirmBtn.addEventListener('click', () => {
    if (selectedIds.length >= 2 && selectedIds.length <= 3) {
      handlers.onCompareBatches([...selectedIds]);
    }
  });

  const compareCancelBtn = document.createElement('button');
  compareCancelBtn.type = 'button';
  compareCancelBtn.className =
    'theme-elevated cursor-pointer rounded-md border px-3 py-1.5 text-xs font-semibold hover:border-zinc-400';
  compareCancelBtn.textContent = 'Batal';
  compareCancelBtn.addEventListener('click', () => {
    compareMode = false;
    selectedIds = [];
    renderList();
  });

  compareActions.append(compareConfirmBtn, compareCancelBtn);
  compareBar.append(compareInfo, compareActions);

  // Message banner
  const msgBanner = document.createElement('div');
  msgBanner.className = 'hidden rounded-md border px-3 py-2 text-xs font-medium';
  let msgTimer: ReturnType<typeof setTimeout> | null = null;

  function showMessage(text: string, tone: 'info' | 'error' = 'info'): void {
    if (msgTimer) clearTimeout(msgTimer);
    msgBanner.textContent = text;
    msgBanner.className =
      tone === 'error'
        ? 'rounded-md border border-red-500/50 bg-red-950/60 px-3 py-2 text-xs font-medium text-red-200'
        : 'rounded-md border border-sky-500/50 bg-sky-950/60 px-3 py-2 text-xs font-medium text-sky-200';
    msgTimer = setTimeout(() => {
      msgBanner.classList.add('hidden');
      msgTimer = null;
    }, 3800);
  }

  // List container
  const listContainer = document.createElement('section');
  listContainer.className = 'grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3';

  shell.append(header, compareBar, msgBanner, listContainer);
  root.replaceChildren(shell);

  function syncCompareBar(): void {
    const canCompare = allItems.length >= 2;
    compareToggleBtn.classList.toggle('hidden', !canCompare);
    compareToggleBtn.disabled = !canCompare;
    if (compareMode) {
      compareToggleBtn.className =
        'cursor-pointer rounded-md border border-emerald-400 bg-emerald-500 px-3 py-1.5 text-xs font-bold text-zinc-950';
      compareBar.classList.remove('hidden');
      compareBar.classList.add('flex');
      const count = selectedIds.length;
      compareConfirmBtn.textContent = `Bandingkan (${count}/3)`;
      compareConfirmBtn.disabled = count < 2 || count > 3;
      compareInfo.textContent =
        count >= 3
          ? 'Maksimal 3 batch sudah dipilih. Ketuk batch terpilih untuk membatalkan.'
          : `Pilih 2–3 batch untuk dibandingkan (${count}/3).`;
    } else {
      compareToggleBtn.className =
        'cursor-pointer rounded-md border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-400 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40';
      compareBar.classList.add('hidden');
      compareBar.classList.remove('flex');
    }
  }

  function toggleBatchSelection(id: string): void {
    const idx = selectedIds.indexOf(id);
    if (idx !== -1) {
      selectedIds.splice(idx, 1);
      renderList();
      return;
    }
    if (selectedIds.length >= 3) {
      showMessage('Maksimal 3 batch dapat dibandingkan sekaligus.', 'info');
      return;
    }
    selectedIds.push(id);
    renderList();
  }

  function renderList(): void {
    syncCompareBar();

    const filtered = !searchTerm
      ? allItems
      : allItems.filter((item) => {
          const hay = [
            item.meta.batchCode,
            item.meta.beanName,
            item.meta.originProcess,
            item.meta.roastLevel,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(searchTerm);
        });

    countBadge.textContent = String(allItems.length);
    listContainer.replaceChildren();

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className =
        'theme-panel col-span-full rounded-lg border p-6 text-center text-sm theme-text-secondary';
      empty.textContent =
        allItems.length === 0
          ? 'Belum ada riwayat batch tersimpan. Selesaikan satu sesi sangrai untuk menyimpannya otomatis di sini.'
          : 'Tidak ada batch yang cocok dengan pencarian.';
      listContainer.append(empty);
      return;
    }

    for (const item of filtered) {
      const isRef = activeReferenceId !== null && item.id === activeReferenceId;
      const selIdx = selectedIds.indexOf(item.id);
      const isSelected = compareMode && selIdx !== -1;
      const isSoftDisabled = compareMode && !isSelected && selectedIds.length >= 3;

      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;

      if (compareMode) {
        card.className = isSelected
          ? 'theme-panel flex cursor-pointer flex-col gap-2 rounded-lg border-2 border-emerald-400 p-4 text-left transition'
          : isSoftDisabled
            ? 'theme-panel flex cursor-pointer flex-col gap-2 rounded-lg border p-4 text-left opacity-55 transition'
            : 'theme-panel flex cursor-pointer flex-col gap-2 rounded-lg border p-4 text-left transition hover:border-emerald-500/70';
      } else {
        card.className = isRef
          ? 'theme-panel flex cursor-pointer flex-col gap-2 rounded-lg border border-sky-500/80 p-4 text-left transition hover:border-sky-400'
          : 'theme-panel flex cursor-pointer flex-col gap-2 rounded-lg border p-4 text-left transition hover:border-amber-500/70';
      }

      const handleCardActivate = () => {
        if (compareMode) {
          toggleBatchSelection(item.id);
        } else {
          handlers.onSelectBatch(item.id);
        }
      };

      card.addEventListener('click', handleCardActivate);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCardActivate();
        }
      });

      const top = document.createElement('div');
      top.className = 'flex flex-wrap items-center justify-between gap-2';

      const codeWrap = document.createElement('div');
      codeWrap.className = 'flex flex-wrap items-center gap-1.5';

      if (compareMode) {
        const chk = document.createElement('span');
        chk.className = isSelected
          ? 'font-mono-tech inline-flex h-5 w-5 items-center justify-center rounded border border-emerald-300 bg-emerald-500 text-[11px] font-bold text-zinc-950'
          : 'font-mono-tech inline-flex h-5 w-5 items-center justify-center rounded border border-zinc-500 text-[11px] font-bold text-transparent';
        chk.textContent = isSelected ? '✓' : '·';
        codeWrap.append(chk);
      }

      const code = document.createElement('span');
      code.className = 'font-mono-tech text-xs font-bold text-amber-400';
      code.textContent = item.meta.batchCode;
      const modePill = document.createElement('span');
      modePill.className =
        item.sourceMode === 'LIVE'
          ? 'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300'
          : item.sourceMode === 'IMPORT'
            ? 'font-mono-tech rounded border border-indigo-400/50 bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300'
            : 'font-mono-tech rounded border border-amber-500/40 bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300';
      modePill.textContent = item.sourceMode;
      codeWrap.append(code, modePill);

      if (isRef) {
        const refBadge = document.createElement('span');
        refBadge.className =
          'font-mono-tech rounded border border-sky-400/70 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-300';
        refBadge.textContent = 'REF AKTIF';
        codeWrap.append(refBadge);
      }

      const dateEl = document.createElement('span');
      dateEl.className = 'font-mono-tech theme-text-muted text-[11px]';
      dateEl.textContent = new Date(item.createdAtIso).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      top.append(codeWrap, dateEl);

      const beanEl = document.createElement('div');
      beanEl.className = 'truncate text-sm font-bold';
      beanEl.textContent = item.meta.beanName.trim() || 'Tanpa Nama Bean';

      const dropEv = item.summary.events.find((e) => e.type === 'DROP');
      const statsRow = document.createElement('div');
      statsRow.className =
        'font-mono-tech grid grid-cols-3 gap-2 rounded border border-zinc-500/20 px-2.5 py-1.5 text-[11px]';

      const statDur = document.createElement('span');
      statDur.textContent = `DUR ${formatMmSs(item.summary.durationSec)}`;
      const statDrop = document.createElement('span');
      statDrop.className = 'text-emerald-400';
      statDrop.textContent = dropEv ? `DROP ${dropEv.bt.toFixed(1)}°` : 'DROP --';
      const statDtr = document.createElement('span');
      statDtr.className = 'text-amber-400 text-right';
      statDtr.textContent =
        item.summary.phases.devPct !== null
          ? `DTR ${item.summary.phases.devPct.toFixed(1)}%`
          : 'DTR --';
      statsRow.append(statDur, statDrop, statDtr);

      const weightText =
        item.meta.greenWeightG !== null && item.meta.roastedWeightG !== null
          ? `${item.meta.greenWeightG}g → ${item.meta.roastedWeightG}g${
              item.meta.weightLossPct !== null
                ? ` (${item.meta.weightLossPct.toFixed(1)}%)`
                : ''
            }`
          : 'Berat belum diisi';
      const bottom = document.createElement('div');
      bottom.className = 'flex items-center justify-between gap-2 text-[11px] theme-text-secondary';
      const wEl = document.createElement('span');
      wEl.className = 'font-mono-tech';
      wEl.textContent = weightText;
      const lvlEl = document.createElement('span');
      lvlEl.textContent = [
        item.meta.roastLevel,
        item.meta.rating !== null ? `★${item.meta.rating}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      bottom.append(wEl, lvlEl);

      // Reference action row (stopPropagation prevents opening reportModal)
      const refRow = document.createElement('div');
      refRow.className = 'flex items-center justify-between gap-2 pt-1 border-t border-zinc-500/15';
      const refHint = document.createElement('span');
      refHint.className = 'font-mono-tech truncate text-[10px] theme-text-muted';
      const bbp = item.bbp ?? item.summary.bbp;
      refHint.textContent = bbp
        ? `BBP ${formatMmSs(bbp.durationSec)}`
        : item.referenceBatchLabel ?? item.summary.referenceBatchLabel
          ? `Ref: ${item.referenceBatchLabel ?? item.summary.referenceBatchLabel}`
          : '';
      const refActionBtn = document.createElement('button');
      refActionBtn.type = 'button';
      if (isRef) {
        refActionBtn.className =
          'cursor-pointer rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-[11px] font-semibold text-zinc-200 hover:border-red-500/60 hover:text-red-300';
        refActionBtn.textContent = 'Lepas Referensi';
        refActionBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          handlers.onClearReference();
        });
      } else {
        refActionBtn.className =
          'cursor-pointer rounded border border-sky-500/50 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-400 hover:bg-sky-500/20';
        refActionBtn.textContent = 'Jadikan Referensi';
        refActionBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          handlers.onSetReference(item.id);
        });
      }
      refRow.append(refHint, refActionBtn);

      card.append(top, beanEl, statsRow, bottom, refRow);
      listContainer.append(card);
    }
  }

  renderList();

  return {
    setBatches(items: BatchListItem[]) {
      allItems = items;
      // Always reset compare selection mode when list refreshes (e.g. delete or Restore JSON)
      compareMode = false;
      selectedIds = [];
      renderList();
    },
    setActiveReferenceId(id: string | null) {
      activeReferenceId = id;
      renderList();
    },
    showMessage,
  };
}
