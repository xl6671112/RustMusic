import React from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import AccompanimentView from "../../src/views/AccompanimentView";
import AiTrackButton from "../../src/components/AiTrackButton";
import AccompanimentBadge from "../../src/components/AccompanimentBadge";
import * as availability from "../../src/accompanimentAvailability";
import { enqueueAccompanimentTask } from "../../src/accompanimentTasks";
import { useStore } from "../../src/store";
import { applyTheme, applyUiTheme } from "../../src/theme";

const source = { kind:"track" as const, id:7, path:"C:/fixture/original.wav", title:"Song", artist:"Artist", album:"Album", durationMs:180000 };
useStore.setState({ current:{ ...source, cover:"" }, ready:true, uiTheme:"standard", theme:"dark" });
applyUiTheme("standard"); applyTheme("dark");
Object.assign(window, { __availability:availability, __generate:() => enqueueAccompanimentTask({ source:source.path, sourceKind:source.kind, sourceId:String(source.id), title:source.title }) });
createRoot(document.getElementById("root")!).render(<div style={{ height:"100vh", display:"flex", flexDirection:"column" }}><div style={{ display:"flex", justifyContent:"flex-end", padding:16 }}><AccompanimentBadge {...source}/><AiTrackButton/></div><AccompanimentView/></div>);
