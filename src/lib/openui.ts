import { OpenUIApiError, OpenUIClient } from "@openuidev/server";

/** Reads THESYS_API_KEY. APP_ID keeps this app's threads apart from other apps on the same key. */
export const openui = new OpenUIClient({ appId: process.env.APP_ID || undefined });

/** Whether the thread is this user's. The id comes from the browser, so check before using it. */
export async function ownsThread(threadId: string, userId: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return (await openui.conversations.get(threadId, { signal })).userId === userId;
  } catch (error) {
    if (error instanceof OpenUIApiError && error.status === 404) return false;
    throw error;
  }
}
