import "./zodConfig";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/themes.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/accounts.css";
import "./styles/hours.css";
import "./styles/azure.css";
import "./styles/ai.css";
import "./styles/work.css";
import "./styles/connectors.css";
import "./styles/forms.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { ConfirmProvider, ToastProvider } from "./ui/primitives";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <ConfirmProvider>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </ConfirmProvider>
    </ToastProvider>
  </StrictMode>,
);
