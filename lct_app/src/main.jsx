import './services/historyLeaveGate.js'; // first: its listener must be added before the router's
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import LostSaveAlert from "./components/threads/LostSaveAlert";
import "./index.css"; // Tailwind or global CSS

const root = ReactDOM.createRoot(document.getElementById("root"));

root.render(
  <React.StrictMode>
    <App />
    <LostSaveAlert />
  </React.StrictMode>
);