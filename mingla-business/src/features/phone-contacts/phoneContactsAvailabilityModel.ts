/**
 * #4764 — pure availability rule for the phone-contacts entry.
 *
 * An OTA can land on a 1.3.1 binary that has no ExpoContacts native module.
 * The entry is then hidden instead of crashing. Web never shows it.
 */
export type OptionalModuleLoader = (name: string) => unknown;

export function resolvePhoneContactsAvailable(
  platformOS: string,
  loadOptional: OptionalModuleLoader | null,
): boolean {
  if (platformOS === "web") return false;
  if (loadOptional === null) return false;
  try {
    return loadOptional("ExpoContacts") != null;
  } catch {
    return false;
  }
}
