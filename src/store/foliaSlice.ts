import type { StateCreator } from "zustand";
import { api } from "../api";
import type { FoliaProvider } from "../types";
import type { Store } from "./contract";
import { capOnlineCache, pinnedIdsOf } from "./onlineCache";
import { resetVipFailStreak } from "./playerSlice";

type Fields = Pick<Store, "folia" | "foliaSearch" | "foliaRefreshStatus" | "foliaSetLogin" | "foliaLogout" | "playFolia">;
const generations = { qishui: 0, bodian: 0 };
const accounts = { qishui: 0, bodian: 0 };
const initial = () => ({ keyword: "", results: [], page: 0, hasMore: false, searching: false, searched: false, loggedIn: false, nickname: "", cache: {} });

// Keep each source's requests, account state and queue metadata independent.
export const createFoliaSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  folia: { qishui: initial(), bodian: initial() },
  async foliaSearch(provider, input, append = false) {
    const keyword = input.trim();
    if (!keyword) return;
    const previous = get().folia[provider];
    if (append && (previous.searching || !previous.hasMore || previous.keyword !== keyword)) return;
    const generation = ++generations[provider];
    const page = append ? previous.page + 1 : 1;
    set((s) => ({ folia: { ...s.folia, [provider]: { ...s.folia[provider], keyword, searching: true, searched: true, ...(!append ? { results: [], hasMore: false } : {}) } } }));
    try {
      const response = await api.foliaSearch(provider, keyword, page);
      if (generation !== generations[provider]) return;
      set((s) => {
        const p = s.folia[provider];
        const cache = { ...p.cache, ...Object.fromEntries(response.songs.map((song) => [song.id, song])) };
        const results = append ? [...p.results, ...response.songs.filter((song) => !p.results.some((old) => old.id === song.id))] : response.songs;
        return { folia: { ...s.folia, [provider]: { ...p, results, page, hasMore: response.hasMore, searching: false, cache: capOnlineCache(provider, cache, p.cache, pinnedIdsOf(provider, s)) } } };
      });
    } catch (error) {
      if (generation !== generations[provider]) return;
      set((s) => ({ folia: { ...s.folia, [provider]: { ...s.folia[provider], searching: false } } }));
      get().toast(String(error), "error");
    }
  },
  async foliaRefreshStatus(provider) {
    const generation = accounts[provider];
    try {
      const status = await api.foliaStatus(provider);
      if (generation === accounts[provider]) get().foliaSetLogin(provider, status.loggedIn, status.nickname);
    } catch (error) { get().toast(String(error), "error"); }
  },
  foliaSetLogin(provider, loggedIn, nickname) {
    ++accounts[provider];
    ++generations[provider];
    resetVipFailStreak();
    set((s) => ({
      folia: { ...s.folia, [provider]: { ...s.folia[provider], loggedIn, nickname, searching: false } },
      unavailable: Object.fromEntries(Object.entries(s.unavailable).filter(([key]) => !key.startsWith(`${provider}:`))),
    }));
  },
  async foliaLogout(provider) {
    ++accounts[provider];
    try { await api.foliaLogout(provider); get().foliaSetLogin(provider, false, ""); }
    catch (error) { get().toast(String(error), "error"); }
  },
  playFolia(provider: FoliaProvider, songs, index) {
    if (!songs.length) return;
    const queue = songs.map((song) => ({ kind: provider, id: song.id }));
    const target = Math.max(0, Math.min(index, queue.length - 1));
    set((s) => {
      const p = s.folia[provider];
      const cache = { ...p.cache, ...Object.fromEntries(songs.map((song) => [song.id, song])) };
      return { folia: { ...s.folia, [provider]: { ...p, cache: capOnlineCache(provider, cache, p.cache, pinnedIdsOf(provider, { queue, likedOnline: s.likedOnline })) } }, queue, qIndex: target, history: [...s.history.slice(-50), s.qIndex], failStreak: 0, failToastId: null, queueExtender: null };
    });
    get().playQueueIndex(target);
  },
});
