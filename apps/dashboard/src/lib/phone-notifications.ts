import { apiClient } from "./api-client";

export function pushSupported() {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
export function applicationServerKey(value: string): ArrayBuffer {
  const decoded = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes.buffer;
}
export async function existingPushSubscription() {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration ? registration.pushManager.getSubscription() : null;
}
export async function disablePhoneNotifications() {
  const subscription = await existingPushSubscription();
  if (!subscription) return;
  // Stop browser delivery even when the backend is temporarily unavailable.
  try { await apiClient.post("/push/unsubscribe", { endpoint: subscription.endpoint }); }
  finally { await subscription.unsubscribe(); }
}
