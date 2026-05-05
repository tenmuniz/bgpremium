import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App.tsx";
import "./index.css";

const isInIframe = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

const hostname = window.location.hostname;
const isPreviewHost =
  hostname.includes("id-preview--") || hostname.includes("lovableproject.com");

if ("serviceWorker" in navigator) {
  if (isInIframe || isPreviewHost) {
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      registrations.forEach((registration) => registration.unregister());
    });
  } else {
    const updateSW = registerSW({
      immediate: true,
      onRegisteredSW: (_swUrl, registration) => {
        registration?.update().catch(() => undefined);

        window.setInterval(() => {
          registration?.update().catch(() => undefined);
        }, 60 * 1000);
      },
      onNeedRefresh: () => {
        updateSW(true);
      },
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      window.location.reload();
    });
  }
}

createRoot(document.getElementById("root")!).render(<App />);
