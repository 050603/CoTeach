"use client";

import { useEffect, useState } from "react";

/** Record navigation changes only the local URL; it never sends a classroom command. */
export function useRecordTab<T extends string>(fallback: T, choices: readonly T[]) {
  const allowed = choices.join("|");
  const [tab, setCurrent] = useState<T>(() => {
    const value = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
    return value && choices.includes(value as T) ? value as T : fallback;
  });
  useEffect(() => {
    const restore = () => {
      const value = new URLSearchParams(window.location.search).get("tab");
      setCurrent(value && allowed.split("|").includes(value) ? value as T : fallback);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [allowed, fallback]);
  function select(next: T) {
    setCurrent(next);
    const query = new URLSearchParams(window.location.search);
    if (next === fallback) query.delete("tab");
    else query.set("tab", next);
    const nextUrl = `${window.location.pathname}${query.size ? `?${query}` : ""}`;
    if (nextUrl !== `${window.location.pathname}${window.location.search}`) window.history.pushState(window.history.state, "", nextUrl);
  }
  return [tab, select] as const;
}
