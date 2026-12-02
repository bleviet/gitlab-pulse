import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { installEscapeAlias } from "./lib/escapeAlias";
import { bootHost } from "./lib/hostBoot";
import { registerServiceWorker } from "./lib/registerSw";

// Before any other key listener, so Ctrl+[ reaches every Escape handler as Escape.
installEscapeAlias(window);
bootHost();
registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
