import { base64ToBytes } from '../../core/binary.ts';
import type {
  ExportFileRequest,
  ExportFileResult,
  FileExportAdapter,
} from '../types.ts';

/**
 * Web Preview fallback adapter: triggers a Blob download via an anchor tag.
 */
export function createWebFilesAdapter(): FileExportAdapter {
  return {
    supportsNativeShare: false,

    async exportFile(params: ExportFileRequest): Promise<ExportFileResult> {
      const { filename, content, mimeType, isBase64 = false } = params;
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
    },
  };
}
