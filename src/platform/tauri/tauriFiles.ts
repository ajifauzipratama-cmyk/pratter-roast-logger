import { base64ToBytes } from '../../core/binary.ts';
import type {
  ExportFileRequest,
  ExportFileResult,
  FileExportAdapter,
} from '../types.ts';

function buildFilters(filename: string): Array<{ name: string; extensions: string[] }> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) {
    return [{ name: 'PNG Image', extensions: ['png'] }];
  }
  if (lower.endsWith('.csv')) {
    return [{ name: 'CSV Table', extensions: ['csv'] }];
  }
  if (lower.endsWith('.json')) {
    return [{ name: 'JSON File', extensions: ['json'] }];
  }
  const dot = filename.lastIndexOf('.');
  if (dot > 0 && dot < filename.length - 1) {
    const ext = filename.slice(dot + 1).toLowerCase();
    return [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }];
  }
  return [];
}

/**
 * Tauri v2 desktop file export adapter using native Save As dialog and scoped plugin-fs writes.
 */
export function createTauriFilesAdapter(): FileExportAdapter {
  return {
    supportsNativeShare: false,

    async exportFile(params: ExportFileRequest): Promise<ExportFileResult> {
      const { filename, content, isBase64 = false, title } = params;
      const { save } = await import('@tauri-apps/plugin-dialog');
      const filters = buildFilters(filename);

      const selectedPath = await save({
        title: title ?? filename,
        defaultPath: filename,
        ...(filters.length > 0 ? { filters } : {}),
      });

      if (!selectedPath) {
        return { status: 'cancelled', filename };
      }

      const { writeFile, writeTextFile } = await import('@tauri-apps/plugin-fs');
      if (isBase64) {
        await writeFile(selectedPath, base64ToBytes(content));
      } else {
        await writeTextFile(selectedPath, content);
      }

      return { status: 'saved', filename, path: selectedPath };
    },
  };
}
