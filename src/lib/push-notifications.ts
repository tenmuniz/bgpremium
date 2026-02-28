import { supabase } from "@/integrations/supabase/client";

/**
 * Checks if the browser supports push notifications.
 */
export function isPushSupported(): boolean {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * Returns the current notification permission state.
 */
export function getPermissionState(): NotificationPermission {
  if (!("Notification" in window)) return "denied";
  return Notification.permission;
}

/**
 * Fetches the VAPID public key from the backend (generates if needed).
 */
async function getVapidPublicKey(): Promise<string> {
  const { data, error } = await supabase.functions.invoke("push-subscribe", {
    body: { action: "get-key" },
  });

  if (error) throw new Error(error.message ?? "Falha ao obter chave VAPID");
  return data.publicKey;
}

/**
 * Converts a base64url-encoded VAPID key to a Uint8Array for PushManager.
 */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Subscribes the current browser to push notifications.
 * Returns true if successful.
 */
export async function subscribeToPush(): Promise<boolean> {
  if (!isPushSupported()) return false;

  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;

  const registration = await navigator.serviceWorker.ready;

  // Check if already subscribed
  const existing = await registration.pushManager.getSubscription();
  if (existing) {
    // Re-send to backend (idempotent via upsert)
    await sendSubscriptionToServer(existing);
    return true;
  }

  const vapidPublicKey = await getVapidPublicKey();

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
  });

  await sendSubscriptionToServer(subscription);
  return true;
}

/**
 * Unsubscribes from push notifications.
 */
export async function unsubscribeFromPush(): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();

  if (subscription) {
    const endpoint = subscription.endpoint;
    await subscription.unsubscribe();

    await supabase.functions.invoke("push-subscribe", {
      body: { action: "unsubscribe", endpoint },
    });
  }
}

/**
 * Returns true if the user is currently subscribed.
 */
export async function isSubscribedToPush(): Promise<boolean> {
  if (!isPushSupported()) return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    return subscription !== null;
  } catch {
    return false;
  }
}

// ── Internal ─────────────────────────────────────────────────────────

async function sendSubscriptionToServer(
  subscription: PushSubscription
): Promise<void> {
  const json = subscription.toJSON();
  await supabase.functions.invoke("push-subscribe", {
    body: {
      action: "subscribe",
      subscription: {
        endpoint: subscription.endpoint,
        p256dh: json.keys?.p256dh ?? "",
        auth: json.keys?.auth ?? "",
      },
    },
  });
}

/**
 * Sends a test push notification to this device.
 */
export async function sendTestPushNotification(): Promise<boolean> {
  if (!isPushSupported()) return false;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;

  const { data, error } = await supabase.functions.invoke("push-subscribe", {
    body: { action: "send-test", endpoint: subscription.endpoint },
  });

  if (error) throw new Error(error.message ?? "Falha ao enviar teste");
  return data?.ok ?? false;
}
