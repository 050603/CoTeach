"use client";

import { createElement, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import styles from "./cosmic-reveal.module.css";

/** Visible SSR content; only offscreen content opts into the one-time reveal. */
export function CosmicReveal({ children, className = "", delay = 0, as: Tag = "div" }: {
  children: ReactNode;
  className?: string;
  delay?: number;
  as?: "div" | "section" | "article" | "li" | "span" | "ul" | "ol";
}) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!element || !("IntersectionObserver" in window)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches || element.getBoundingClientRect().top < window.innerHeight) return;
    element.setAttribute("data-reveal", "waiting");
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      element.setAttribute("data-reveal", "visible");
      observer.disconnect();
    }, { threshold: 0, rootMargin: "0px 0px -24px 0px" });
    const show = () => {
      if (reduced.matches) { element.removeAttribute("data-reveal"); observer.disconnect(); }
    };
    observer.observe(element);
    reduced.addEventListener("change", show);
    return () => { observer.disconnect(); reduced.removeEventListener("change", show); element.removeAttribute("data-reveal"); };
  }, [element]);
  return createElement(Tag, {
    ref: setElement,
    className: `${styles.reveal} ${className}`,
    style: { "--reveal-delay": `${delay}ms` } as CSSProperties,
  }, children);
}
