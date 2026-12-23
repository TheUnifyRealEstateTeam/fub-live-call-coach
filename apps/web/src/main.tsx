import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { FubPanel } from "./FubPanel";
import "./styles.css";

const panel = window.location.pathname === "/fub-panel" || window.location.pathname.startsWith("/fub-panel/");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {panel ? <FubPanel /> : <App />}
  </React.StrictMode>,
);
