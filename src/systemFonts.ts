import { invoke } from "@tauri-apps/api/core";

let request: Promise<string[]> | undefined;
export function readSystemFonts() {
  return request ??= invoke<string[]>("get_system_fonts").catch(error => { request = undefined; throw error; });
}
