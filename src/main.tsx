import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { StepsPage, readStepsLink } from "./components/PhoneSteps";
import "@fontsource-variable/overpass";
import "@fontsource-variable/overpass-mono";
import "./styles/resolve.css";

const container = document.getElementById("root");
if (!container) throw new Error("No #root element in index.html");

const steps = readStepsLink(window.location.hash);

createRoot(container).render(
  <React.StrictMode>
    {steps ? <StepsPage diagnosisKey={steps.key} os={steps.os} /> : <App />}
  </React.StrictMode>
);
