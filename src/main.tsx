import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ToastProvider } from "./toast";
import { DialogProvider } from "./dialogs";
import { ContextMenuProvider } from "./components/ContextMenu";
import "./styles/global.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ToastProvider>
      <DialogProvider>
        <ContextMenuProvider>
          <App />
        </ContextMenuProvider>
      </DialogProvider>
    </ToastProvider>
  </React.StrictMode>
);
