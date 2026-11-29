import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import LyricsFontPicker from "../../src/components/LyricsFontPicker";
import JizuraSettings from "../../src/components/JizuraSettings";
import { initialJizuraSettings } from "../../src/jizuraSettings";
import "./system-fonts.css";

function Fixture() {
  const [font, setFont] = useState({ font: "Arial, sans-serif", fontFile: "old.ttf", fontName: "Imported" });
  const [jizura, setJizura] = useState(initialJizuraSettings);
  if (location.search.includes("jizura")) return <main style={{ maxWidth: 700, padding: 16 }}><JizuraSettings value={jizura} onChange={setJizura} /><output hidden>{JSON.stringify(jizura)}</output></main>;
  return <main style={{ maxWidth: 600, padding: 16 }}>
    <LyricsFontPicker value={font} onChange={next => setFont(previous => ({ ...previous, ...next }))} />
    <output hidden>{JSON.stringify(font)}</output>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
