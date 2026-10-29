"use client";

import { useEffect, useRef } from "react";
import { GraduationCap, Presentation, Sparkles } from "lucide-react";
import { CoTeachLogoAnimation } from "./coteach-logo-animation";
import styles from "./brand-scene.module.css";

/** Decorative motion never owns page navigation or form state. */
export function BrandScene({
  variant = "home",
  role,
  className = "",
}: {
  variant?: "home" | "auth";
  role?: "teacher" | "student";
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = root.current;
    if (!element || !("IntersectionObserver" in window)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let visible = false;
    let frame = 0;
    const reset = () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty("--scene-x");
      element.style.removeProperty("--scene-y");
    };
    const sync = () => {
      const running = visible && !document.hidden && !reduced.matches;
      element.dataset.running = String(running);
      if (running) element.dataset.started = "true";
      else reset();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    }, { threshold: 0.15 });
    const move = (event: PointerEvent) => {
      if (!pointer.matches || event.pointerType === "touch" || element.dataset.running !== "true") return;
      const bounds = element.getBoundingClientRect();
      const x = Math.max(-8, Math.min(8, ((event.clientX - bounds.left) / bounds.width - 0.5) * 16));
      const y = Math.max(-8, Math.min(8, ((event.clientY - bounds.top) / bounds.height - 0.5) * 16));
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        element.style.setProperty("--scene-x", `${x}px`);
        element.style.setProperty("--scene-y", `${y}px`);
      });
    };
    observer.observe(element);
    reduced.addEventListener("change", sync);
    pointer.addEventListener("change", reset);
    document.addEventListener("visibilitychange", sync);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", reset);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", sync);
      pointer.removeEventListener("change", reset);
      document.removeEventListener("visibilitychange", sync);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", reset);
      reset();
    };
  }, []);

  return (
    <div ref={root} className={`${styles.scene} ${className}`} data-brand-scene={variant} data-role={role}>
      <div className={styles.depth}>
        <div className={styles.backdrop} aria-hidden="true" />
        <div className={styles.plane} aria-hidden="true" />
        <div className={styles.orbits} aria-hidden="true">
          <div className={styles.track} />
          <div className={styles.trackInner} />
          <svg className={styles.signals} viewBox="0 0 800 340" fill="none">
            <g transform="translate(400 170) rotate(-12) scale(1 .36)">
              <g className={styles.orbit} data-scene-ambient=""><circle cx="370" r="6" fill="#1aa7ae" /></g>
            </g>
            <g transform="translate(400 170) rotate(12) scale(1 .3)">
              <g className={styles.orbitReverse} data-scene-ambient=""><circle cx="310" r="5" fill="#d7aa52" /></g>
            </g>
          </svg>
        </div>
        <div className={styles.logo}><CoTeachLogoAnimation playback="once" /></div>
        <div className={`${styles.node} ${styles.teacher}`} aria-hidden="true">
          <span data-scene-ambient=""><Presentation size={18} strokeWidth={1.6} />教师<i /></span>
        </div>
        <div className={`${styles.node} ${styles.student}`} aria-hidden="true">
          <span data-scene-ambient=""><GraduationCap size={19} strokeWidth={1.6} />学生<i /></span>
        </div>
        <div className={`${styles.node} ${styles.ai}`} aria-hidden="true">
          <span data-scene-ambient=""><Sparkles size={17} strokeWidth={1.6} />AI<i /></span>
        </div>
        <span className={styles.coordinate} aria-hidden="true">共创，让学习发生</span>
      </div>
    </div>
  );
}
