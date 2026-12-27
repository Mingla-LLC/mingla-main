import { trackedInvoke } from "./supabase";

/**
 * #4931: tell someone about an answer that is already saved. Never throws, so the answer stands
 * when this fails. An edge function that refuses comes back as `error` and does not throw, so both
 * are logged. The server keeps one alert per answer.
 */
export async function tellAsker(functionName: string, body: Record<string, unknown>): Promise<void> {
  try {
    const { error } = await trackedInvoke(functionName, { body });
    if (error) throw error;
  } catch (failure) {
    console.warn(`[tellAsker] ${functionName} did not go:`, failure);
  }
}
