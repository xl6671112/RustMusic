import { Component, type ErrorInfo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import FeedbackSettings from "./FeedbackSettings";

export default class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    void invoke("record_ui_error", { message: `${error.message}\n${info.componentStack ?? ""}`.slice(0, 4096), source: "react" }).catch(() => {});
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="h-screen overflow-auto bg-[var(--bg)] p-6 text-[var(--ink)]">
      <div className="mx-auto max-w-xl space-y-5">
        <h1 className="text-xl font-semibold">播放器界面遇到错误</h1>
        <button type="button" className="btn-secondary flex items-center gap-2" onClick={() => window.location.reload()}><RefreshCw size={16} />重新加载界面</button>
        <FeedbackSettings />
      </div>
    </main>;
  }
}
