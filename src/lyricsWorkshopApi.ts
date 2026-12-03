import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { exportLyricsHtml, importLyricsHtml } from "./lyricsWorkshop";
import type { LyricsTemplate } from "./obsLyricsTemplates";

type Request = {id:string;operation:"import"|"export";input:LyricsTemplate&{html:string}};
export async function startLyricsWorkshopApi() {
  return listen<Request>("lyrics-workshop-api",({payload})=>{
    void(async()=>{
      try {
        const result=payload.operation==="export"?await(await exportLyricsHtml(payload.input)).text():await importLyricsHtml(new Blob([payload.input.html],{type:"text/html"}));
        await invoke("complete_lyrics_workshop_api",{id:payload.id,result});
      }catch(error){await invoke("complete_lyrics_workshop_api",{id:payload.id,error:String(error)}).catch(()=>{});}
    })();
  });
}
