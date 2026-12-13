import type { ContactImportFile } from "../../services/contactImportService";

/** #4764 — the CSV goes to the app cache only for the upload, then is deleted by the OS cache policy. */
export async function writePhoneContactsCsvFile(csv: string, name: string): Promise<ContactImportFile> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { File, Paths } = require("expo-file-system") as typeof import("expo-file-system");
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.write(csv);
  return { uri: file.uri, name, mimeType: "text/csv", size: csv.length };
}
