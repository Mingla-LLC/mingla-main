export const readAsStringBase64Async = async (uri: string): Promise<string> => {
  const FileSystem = await import("expo-file-system/legacy");
  return FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
};

export const getFileInfoAsync = async (
  uri: string,
): Promise<{ exists?: boolean; size?: unknown }> => {
  const FileSystem = await import("expo-file-system/legacy");
  return FileSystem.getInfoAsync(uri);
};

export const createMultipartUploadTask = async (
  url: string,
  fileUri: string,
  options: {
    fieldName: string;
    httpMethod: string;
    mimeType: string;
    parameters: Record<string, string>;
  },
  onProgress: (event: {
    totalBytesSent: number;
    totalBytesExpectedToSend: number;
  }) => void,
): Promise<{ uploadAsync: () => Promise<unknown>; cancelAsync?: () => Promise<void> }> => {
  const FileSystem = await import("expo-file-system/legacy");
  return FileSystem.createUploadTask(
    url,
    fileUri,
    {
      ...options,
      sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
      uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    },
    onProgress,
  );
};

// META-ORCH-1270 — raw binary upload task for the Bunny TUS PATCH leg. Uploads
// the file bytes verbatim as the request body (no multipart wrapper). Uses
// expo-file-system's BINARY_CONTENT upload type — already supported by the
// installed expo-file-system, so NO new native module is added (OTA-safe).
export const createBinaryUploadTask = async (
  url: string,
  fileUri: string,
  options: {
    httpMethod: "POST" | "PUT" | "PATCH";
    headers: Record<string, string>;
  },
  onProgress: (event: {
    totalBytesSent: number;
    totalBytesExpectedToSend: number;
  }) => void,
): Promise<{ uploadAsync: () => Promise<unknown>; cancelAsync?: () => Promise<void> }> => {
  const FileSystem = await import("expo-file-system/legacy");
  return FileSystem.createUploadTask(
    url,
    fileUri,
    {
      headers: options.headers,
      httpMethod: options.httpMethod,
      sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    },
    onProgress,
  );
};

// issue #4921 — the one-time clear of the OLD expo-video disk cache on iOS
// (app/_layout.tsx hands this to startLegacyVideoCacheCleanup). It lives here,
// behind the platform split, so expo-file-system never reaches the web boot
// chunk. A missing cache directory is a failure the cleanup reports.
export const deleteLegacyExpoVideoCacheAsync = async (): Promise<void> => {
  const FileSystem = await import("expo-file-system/legacy");
  const cacheDirectory = FileSystem.cacheDirectory;
  if (cacheDirectory === null) {
    throw new Error("no cache directory");
  }
  await FileSystem.deleteAsync(`${cacheDirectory}expo-video-cache`, {
    idempotent: true,
  });
};

// #4969 — guest chat file actions (download a document to the cache, save it to a
// folder the person picks on Android). Here, behind the platform split, so
// expo-file-system never reaches Host web's startup chunk.
export const downloadToCacheAsync = async (
  url: string,
  fileName: string,
): Promise<{ status: number; uri: string }> => {
  const FileSystem = await import("expo-file-system/legacy");
  const target = `${FileSystem.cacheDirectory ?? ""}${fileName}`;
  const result = await FileSystem.downloadAsync(url, target);
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
  }
  return { status: result.status, uri: result.uri };
};

/** The folder the person picked (Android Storage Access Framework), or null if they backed out. */
export const pickSaveFolderAsync = async (): Promise<string | null> => {
  const FileSystem = await import("expo-file-system/legacy");
  const permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
  return permission.granted ? permission.directoryUri : null;
};

export const saveFileToFolderAsync = async (
  folderUri: string,
  localUri: string,
  baseName: string,
  mimeType: string,
): Promise<void> => {
  const FileSystem = await import("expo-file-system/legacy");
  const target = await FileSystem.StorageAccessFramework.createFileAsync(folderUri, baseName, mimeType);
  const data = await FileSystem.readAsStringAsync(localUri, { encoding: FileSystem.EncodingType.Base64 });
  await FileSystem.writeAsStringAsync(target, data, { encoding: FileSystem.EncodingType.Base64 });
};
