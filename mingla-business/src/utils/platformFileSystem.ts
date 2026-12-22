export const readAsStringBase64Async = async (_uri: string): Promise<string> => {
  throw new Error("Native file reads are unavailable on web.");
};

export const getFileInfoAsync = async (
  _uri: string,
): Promise<{ exists?: boolean; size?: unknown }> => ({ exists: false });

// Signature mirrors platformFileSystem.native.ts so the platform-split module
// contract agrees under tsc (which resolves this web variant). The args are
// intentionally ignored — web never runs the native multipart task; it uses the
// TUS/XHR path in the processing service. Underscore-prefixed = deliberate no-op.
export const createMultipartUploadTask = async (
  _url: string,
  _fileUri: string,
  _options: {
    fieldName: string;
    httpMethod: string;
    mimeType: string;
    parameters: Record<string, string>;
  },
  _onProgress: (event: {
    totalBytesSent: number;
    totalBytesExpectedToSend: number;
  }) => void,
): Promise<{
  uploadAsync: () => Promise<unknown>;
  cancelAsync?: () => Promise<void>;
}> => ({
  uploadAsync: async () => {
    throw new Error("Native multipart upload tasks are unavailable on web.");
  },
});

// META-ORCH-1270 — web never uses the native binary task; the Bunny TUS PATCH
// on web is driven by XHR in the processing service. This stub keeps the module
// shape symmetric so imports resolve on web.
export const createBinaryUploadTask = async (
  _url: string,
  _fileUri: string,
  _options: {
    httpMethod: "POST" | "PUT" | "PATCH";
    headers: Record<string, string>;
  },
  _onProgress: (event: {
    totalBytesSent: number;
    totalBytesExpectedToSend: number;
  }) => void,
): Promise<{
  uploadAsync: () => Promise<unknown>;
  cancelAsync?: () => Promise<void>;
}> => ({
  uploadAsync: async () => {
    throw new Error("Native binary upload tasks are unavailable on web.");
  },
});

// issue #4921 — web never had an expo-video disk cache, and the web
// startLegacyVideoCacheCleanup is a no-op that never calls this. Kept so the
// platform-split module shape matches platformFileSystem.native.ts.
export const deleteLegacyExpoVideoCacheAsync = async (): Promise<void> => {
  throw new Error("The expo-video disk cache does not exist on web.");
};

// #4969 — web stubs for the guest chat file actions (they branch on Platform.OS
// first and never reach these on web). Signatures mirror the native file.
const unavailable = async (): Promise<never> => {
  throw new Error("Native files are unavailable on web.");
};
export const downloadToCacheAsync = unavailable as unknown as (url: string, fileName: string) => Promise<{ status: number; uri: string }>;
export const pickSaveFolderAsync = async (): Promise<string | null> => null;
export const saveFileToFolderAsync = unavailable as unknown as (folderUri: string, localUri: string, baseName: string, mimeType: string) => Promise<void>;
