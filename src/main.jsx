import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.jsx";
import { MotionConfig } from "motion/react";
import { addCollection } from "@iconify/react";
import icons from "./icons.json";
import "@fontsource-variable/plus-jakarta-sans/wght.css";
import "@fontsource-variable/noto-naskh-arabic/wght.css";
import "./experience.css";
import "./ui.css";

// The icons in use ship with the app, so they appear instantly and offline.
// Solar icon set by 480 Design, CC BY 4.0. Icons not listed in icons.json are
// still fetched from Iconify at runtime.
addCollection(icons);

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </StrictMode>,
);
