import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import { SettingsWindowApp } from "./app/settings-window";
import { ErrorBoundary } from "./components/app/error-boundary";
import "./styles/globals.css";

const isSettingsWindow =
  new URLSearchParams(window.location.search).get("window") === "settings" ||
  (isTauri() && getCurrentWindow().label === "settings");
const Root = isSettingsWindow ? SettingsWindowApp : App;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </React.StrictMode>,
);
