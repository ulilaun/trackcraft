import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { keepFocusOnChartClick } from "./utils/chartFocus";
import "./styles/index.css";

document.addEventListener("mousedown", keepFocusOnChartClick);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
