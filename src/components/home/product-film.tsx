"use client";

import { useRef, useState } from "react";
import { Play } from "lucide-react";
import { browserAppUrl } from "@/lib/browser/campus-path";
import { CosmicReveal } from "./cosmic-reveal";
import styles from "./product-film.module.css";

const VIDEO_SRC = "/media/coteach/overview-v8.mp4";

export function ProductFilm() {
  const src = browserAppUrl(VIDEO_SRC);
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);

  async function play() {
    setFailed(false);
    try {
      await video.current?.play();
      video.current?.focus({ preventScroll: true });
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotSupportedError") setFailed(true);
      // Keep native controls available if the browser declines scripted playback.
      video.current?.focus();
    }
  }

  return <section id="product-film" className={styles.section} aria-labelledby="product-film-title">
    <CosmicReveal className={styles.inner}>
      <div className={styles.heading}>
        <p>CoTeach 介绍短片</p>
        <h2 id="product-film-title">从一个想法，到一堂好课</h2>
      </div>
      <div className={styles.player}>
        <video ref={video} controls playsInline preload="none" width={1920} height={1080}
          poster={browserAppUrl("/media/coteach/overview-v8.webp")} aria-label="CoTeach 系统介绍视频"
          onPlay={() => setStarted(true)} onError={() => setFailed(true)}>
          <source src={src} type="video/mp4" onError={() => setFailed(true)} />
          当前浏览器不支持视频播放，请<a href={src}>打开视频</a>观看。
        </video>
        {!started && !failed && <button type="button" className={styles.play} onClick={play} aria-label="播放 CoTeach 介绍短片">
          <Play size={28} fill="currentColor" strokeWidth={1.5} aria-hidden="true" />
        </button>}
      </div>
      {failed && <p className={styles.fallback} role="status">视频暂时无法播放，<a href={src}>打开视频文件</a>观看。</p>}
    </CosmicReveal>
  </section>;
}
