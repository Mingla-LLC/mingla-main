// #4931: app versions already on people's phones register only with the old provider. Until those
// are gone, we read a person's phones from it just before sending.
export interface Phone {
  platform: "ios" | "android";
  token: string;
}
export interface LookupCredentials {
  appId: string;
  restKey: string;
}

/** Every phone the provider lists for this person now; null when it could not say. */
export async function lookUpPhones(
  creds: LookupCredentials,
  userId: string,
  fetchImpl: typeof fetch,
  timeoutMs = 8000,
): Promise<Phone[] | null> {
  if (!creds.appId || !creds.restKey) return null;
  try {
    const res = await fetchImpl(
      `https://api.onesignal.com/apps/${encodeURIComponent(creds.appId)}/users/by/external_id/${encodeURIComponent(userId)}`,
      { headers: { authorization: `Key ${creds.restKey}` }, signal: AbortSignal.timeout(timeoutMs) },
    );
    if (res.status === 404) {
      await res.body?.cancel();
      return [];
    }
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = await res.json() as { subscriptions?: unknown };
    if (body.subscriptions === undefined) return [];
    if (!Array.isArray(body.subscriptions)) return null;
    const phones: Phone[] = [];
    for (const s of body.subscriptions as Array<{ type?: string; enabled?: boolean; token?: string }>) {
      const platform = s.type === "iOSPush" ? "ios" : s.type === "AndroidPush" ? "android" : null;
      if (platform && s.enabled === true && typeof s.token === "string" && s.token.length >= 32) {
        phones.push({ platform, token: s.token });
      }
    }
    return phones;
  } catch {
    return null;
  }
}
