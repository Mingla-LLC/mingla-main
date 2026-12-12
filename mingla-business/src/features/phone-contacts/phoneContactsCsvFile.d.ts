import type { ContactImportFile } from "../../services/contactImportService";

/** Writes the picked-contacts CSV somewhere the upload can read it. */
export function writePhoneContactsCsvFile(csv: string, name: string): Promise<ContactImportFile>;
