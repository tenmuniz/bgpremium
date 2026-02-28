import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

// SW is registered via injectManifest strategy; vite-plugin-pwa handles it.
// We manually register to ensure push events work.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .catch((err) => console.warn("SW registration failed:", err));
}

createRoot(document.getElementById("root")!).render(<App />);
