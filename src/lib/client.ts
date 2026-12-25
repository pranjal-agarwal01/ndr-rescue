"use client";
// Browser-side helpers: a JSON fetch wrapper and a polling hook.
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.error?.message ?? `Request failed (${response.status})`);
  return data as T;
}

/**
 * Fetch `url` now and then every `everyMs`, pausing while the tab is hidden.
 * Pass null to stop. Returns the latest data and a `refresh` to call after a change.
 */
export function usePoll<T>(url: string | null, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(url);
  current.current = url;

  const refresh = useCallback(async () => {
    const asked = current.current;
    if (!asked) return;
    try {
      const result = await api<T>(asked);
      if (current.current === asked) { setData(result); setError(null); } // ignore answers to an old url
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) window.location.href = "/login";
      else if (current.current === asked) setError(e instanceof Error ? e.message : "Could not load");
    }
  }, []);

  useEffect(() => {
    setData(null);
    if (!url) return;
    refresh();
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, everyMs);
    return () => clearInterval(timer);
  }, [url, everyMs, refresh]);

  return { data, error, refresh };
}

const TIME = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

export const clock = (iso: string | Date) => TIME.format(new Date(iso));
export const dayLabel = (iso: string | Date) => DAY.format(new Date(iso));

export function ago(iso: string | Date | null): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h`;
  return dayLabel(iso);
}
