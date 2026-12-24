/**
 * #4931 — tells the server which phone to send this person's pushes to.
 *
 * Never blocks or breaks anything: every call is fire-and-forget (sign-out waits
 * a short, bounded time), every failure is swallowed, and a server without the
 * functions (PGRST202) stops the service until the next launch.
 *
 * Import-free so it runs under node:test.
 */
export type PushPermission = 'granted' | 'denied' | 'not_determined';

export interface RegistrationDeps {
  platform: 'ios' | 'android';
  appBuild: () => string | null;
  permission: () => Promise<PushPermission | null>;
  /** The signed-in person the server calls would act for. */
  sessionUserId: () => Promise<string | null>;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ error: { code?: string } | null }>;
  /** Remembers, across launches, whose phone the server thinks this is. */
  store: { get: () => Promise<string | null>; set: (value: string) => Promise<void>; remove: () => Promise<void> };
  now?: () => number;
  /** How long sign-out waits for the server. */
  signOutTimeoutMs?: number;
}

export const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
export const SIGN_OUT_TIMEOUT_MS = 2000;
const MISSING_FUNCTION = 'PGRST202';

export function createPushRegistration(deps: RegistrationDeps) {
  const now = deps.now ?? Date.now;
  let userId: string | null = null;
  let token: string | null = null;
  let disabled = false;
  /** What the server last accepted. */
  let sent: { signature: string; userId: string; token: string; at: number } | null = null;
  let queue: Promise<void> = Promise.resolve();

  const recorded = async (): Promise<{ userId: string; token: string } | null> => {
    try {
      const value = JSON.parse((await deps.store.get()) ?? 'null') as { userId?: unknown; token?: unknown } | null;
      return typeof value?.userId === 'string' && typeof value.token === 'string'
        ? { userId: value.userId, token: value.token }
        : null;
    } catch {
      return null;
    }
  };

  /** Needs no session. What fails (no signal) is tried again at the next launch or return. */
  async function release(): Promise<void> {
    const phone = await recorded();
    if (!phone || userId === phone.userId) return;
    if (!disabled) {
      const { error } = await deps.rpc('unregister_push_device', {
        p_app: 'consumer', p_platform: deps.platform, p_token: phone.token, p_user_id: phone.userId,
      });
      if (error && error.code !== MISSING_FUNCTION) return;
      if (error) disabled = true;
    }
    await deps.store.remove();
  }

  /** Nobody is signed in on this phone, not even a session still being restored. */
  async function releaseIfSignedOut(): Promise<void> {
    if (userId !== null || (await deps.sessionUserId()) !== null) return;
    await release();
  }

  const usableToken = (value: string | null): string | null => {
    if (!value) return null;
    const cleaned = deps.platform === 'ios' ? value.toLowerCase() : value;
    if (/\s/.test(cleaned) || cleaned.length < 32) return null;
    if (deps.platform === 'ios' && !/^[0-9a-f]+$/.test(cleaned)) return null;
    return cleaned;
  };

  async function register(force: boolean): Promise<void> {
    const forUser = userId;
    const forToken = token;
    if (disabled || !forUser || !forToken) return;
    const permission = await deps.permission();
    if (!permission || userId !== forUser) return;
    const build = deps.appBuild();
    const signature = [forUser, forToken, permission, build].join('|');
    if (sent && sent.signature === signature && !(force && now() - sent.at >= REFRESH_AFTER_MS)) return;
    // Written first: if the answer is lost, sign-out still knows there may be something to remove.
    await deps.store.set(JSON.stringify({ userId: forUser, token: forToken }));
    const { error } = await deps.rpc('register_push_device', {
      p_app: 'consumer',
      p_platform: deps.platform,
      p_token: forToken,
      p_permission: permission,
      p_app_build: build,
    });
    if (error) {
      if (error.code === MISSING_FUNCTION) disabled = true;
      return;
    }
    // Signed out while this was on its way: signOut removes it, so nothing is on record.
    if (userId === forUser) sent = { signature, userId: forUser, token: forToken, at: now() };
  }

  const enqueue = (work: () => Promise<void>): Promise<void> => {
    queue = queue.then(work).catch(() => undefined);
    return queue;
  };

  const schedule = (force = false): Promise<void> => {
    return enqueue(() => (userId === null ? releaseIfSignedOut() : register(force)));
  };

  return {
    setUser(next: string | null): Promise<void> {
      userId = next;
      if (next) return schedule();
      sent = null;
      return enqueue(releaseIfSignedOut);
    },
    setToken(next: string | null): Promise<void> {
      const cleaned = usableToken(next);
      if (!cleaned) return Promise.resolve();
      token = cleaned;
      return schedule();
    },
    /** Permission may have changed. */
    refresh: (): Promise<void> => schedule(),
    /** Back to the front: at most once a day unless something changed. */
    onForeground: (): Promise<void> => schedule(true),
    /** Before sign-out. Returns within the timeout whatever happens; see `release`. */
    async signOut(): Promise<void> {
      userId = null;
      sent = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        // After a registration still on its way, or that would undo this.
        enqueue(async () => { if (userId === null) await release(); }),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, deps.signOutTimeoutMs ?? SIGN_OUT_TIMEOUT_MS); }),
      ]);
      clearTimeout(timer);
    },
  };
}

export type PushRegistration = ReturnType<typeof createPushRegistration>;
