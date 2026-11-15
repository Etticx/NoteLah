"use client";

import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";

/** The small always-on-top box opened by the global quick-add shortcut. */
export default function Capture() {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => { setError(""); input.current?.focus(); };
    focus(); window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  return <form className="capture" onSubmit={async (event) => {
    event.preventDefault();
    if (!text.trim()) return;
    try { await window.notelah!.capture(text.trim()); setText(""); }
    catch (failure) { setError((failure as Error).message); }
  }}>
    <Plus size={19} strokeWidth={1.65} />
    <input ref={input} aria-label="Add a task to Today" placeholder="Add to Today… (Enter to save, Esc to close)" value={text} maxLength={500} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") window.notelah?.hideCapture(); }} />
    {error && <span className="capture-error" role="alert">{error}</span>}
  </form>;
}
