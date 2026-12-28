import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import type {
  ExportFileRequest,
  ExportFileResult,
  FileExportAdapter,
} from '../types.ts';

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
 * Capacitor Android file export adapter: writes to Cache and opens the native Share Sheet.
 * Quietly returns status: 'cancelled' when the user dismisses the Android Share Sheet.
 */
export function createCapacitorFilesAdapter(): FileExportAdapter {
  return {
    supportsNativeShare: true,

    async exportFile(params: ExportFileRequest): Promise<ExportFileResult> {
      const { filename, content, isBase64 = false, title } = params;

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
    },
  };
}
