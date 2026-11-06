"use client";

import { useEffect, useRef } from "react";

type Subscription = { active: boolean; polling: boolean; initialized: boolean; running: boolean; refresh: () => unknown };
type RefreshGroup = { subscriptions: Set<Subscription>; timer?: number; initial?: number; visible: () => void; online: () => void };
const groups = new Map<string, RefreshGroup>();

function run(subscription: Subscription) {
  if (document.hidden || subscription.running) return;
  subscription.initialized = true;
  subscription.running = true;
  // Read callbacks own their error presentation. Keep one slow read from overlapping itself.
  Promise.resolve().then(() => subscription.active ? subscription.refresh() : undefined).catch(() => undefined).finally(() => { subscription.running = false; });
}

function updateTimer(group: RefreshGroup) {
  const polling = !document.hidden && [...group.subscriptions].some(subscription => subscription.polling);
  if (!polling && group.timer !== undefined) { window.clearInterval(group.timer); group.timer = undefined; }
  if (polling && group.timer === undefined) group.timer = window.setInterval(() => {
    if (!document.hidden) for (const subscription of group.subscriptions) if (subscription.polling) run(subscription);
  }, 15_000);
}

function subscribe(key: string, refresh: () => unknown, polling: boolean) {
  let group = groups.get(key);
  if (!group) {
    const subscriptions = new Set<Subscription>();
    group = { subscriptions, visible: () => undefined, online: () => undefined };
    const current = group;
    current.visible = () => {
      updateTimer(current);
      if (!document.hidden) for (const subscription of current.subscriptions) if (subscription.polling || !subscription.initialized) run(subscription);
    };
    current.online = () => { if (!document.hidden) for (const subscription of current.subscriptions) if (subscription.polling) run(subscription); };
    groups.set(key, current);
    document.addEventListener("visibilitychange", current.visible);
    window.addEventListener("online", current.online);
  }
  const current = group;
  const subscription: Subscription = { refresh, active: true, polling, initialized: false, running: false };
  current.subscriptions.add(subscription);
  updateTimer(current);
  if (current.initial === undefined) current.initial = window.setTimeout(() => {
    current.initial = undefined;
    for (const item of current.subscriptions) if (!item.initialized) run(item);
  }, 0);
  return () => {
    subscription.active = false;
    current.subscriptions.delete(subscription);
    updateTimer(current);
    if (current.subscriptions.size) return;
    if (current.initial !== undefined) window.clearTimeout(current.initial);
    document.removeEventListener("visibilitychange", current.visible);
    window.removeEventListener("online", current.online);
    groups.delete(key);
  };
}

/** One classroom/role clock for snapshots and process-job status; history reads once. */
export function useEvaluationRefresh(instanceId: string, role: "teacher" | "student", refresh: () => unknown, enabled = true, polling = true, readKey?: string) {
  const callback = useRef(refresh);
  useEffect(() => { callback.current = refresh; }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    return subscribe(`${role}:${instanceId}`, () => callback.current(), polling);
  }, [enabled, instanceId, polling, readKey, role]);
}
