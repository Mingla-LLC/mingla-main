import type { ContactImportFile } from "../../services/contactImportService";

export async function writePhoneContactsCsvFile(csv: string, name: string): Promise<ContactImportFile> {
  const webFile = new File([csv], name, { type: "text/csv" });
  return { uri: "", name, mimeType: "text/csv", size: webFile.size, webFile };
}
