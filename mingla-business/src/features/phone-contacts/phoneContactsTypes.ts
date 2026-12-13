/** #4764 — one contact as the picker sees it (read only after the host acts). */
export type PhoneContact = {
  id: string;
  name: string;
  phones: string[];
  emails: string[];
};

/**
 * granted = full access; limited = iOS 18 "selected contacts only";
 * denied = cannot ask again (Settings); undetermined = not asked yet.
 */
export type PhoneContactsPermission = "granted" | "limited" | "denied" | "undetermined";

export type ExpoPermissionLike = {
  status?: string;
  granted?: boolean;
  canAskAgain?: boolean;
  accessPrivileges?: "all" | "limited" | "none";
};

export function toPhoneContactsPermission(r: ExpoPermissionLike | null | undefined): PhoneContactsPermission {
  if (!r) return "denied";
  if (r.granted === true || r.status === "granted") {
    return r.accessPrivileges === "limited" ? "limited" : "granted";
  }
  if (r.status === "undetermined" || (r.status !== "granted" && r.canAskAgain === true)) {
    return "undetermined";
  }
  return "denied";
}

type RawContact = {
  id?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  phoneNumbers?: Array<{ number?: string; digits?: string }>;
  emails?: Array<{ email?: string }>;
};

export function toPhoneContact(raw: RawContact, index: number): PhoneContact {
  const name =
    (raw.name ?? "").trim() || [raw.firstName, raw.lastName].filter(Boolean).join(" ").trim();
  const phones = (raw.phoneNumbers ?? [])
    .map((p) => String(p.number ?? p.digits ?? "").trim())
    .filter((p) => p.length > 0);
  const emails = (raw.emails ?? []).map((e) => String(e.email ?? "").trim()).filter((e) => e.length > 0);
  return { id: raw.id ?? `contact-${index}`, name, phones, emails };
}
