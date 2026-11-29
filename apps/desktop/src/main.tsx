import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../../packages/ui/src/styles/fonts.css";
import "../../../packages/ui/src/styles/tokens.css";
import "../../../packages/ui/src/styles/global.css";
import { App } from "../../../packages/ui/src/App";
import { bootDesktop } from "./tauriEnv";

bootDesktop();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
