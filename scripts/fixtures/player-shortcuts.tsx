import React from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import PlayerShortcutsSettings from "../../src/components/PlayerShortcutsSettings";
import { applyTheme, applyUiTheme } from "../../src/theme";
applyUiTheme("standard");
applyTheme("dark");
createRoot(document.getElementById("root")!).render(<main style={{ padding: 20, maxWidth: 720 }}><PlayerShortcutsSettings /></main>);
