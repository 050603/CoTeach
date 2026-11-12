"use client";

import { useRef } from "react";
import { ArrowRight, BookOpen, Network, School } from "lucide-react";
import { AnnouncementDialog } from "./announcement-dialog";
import styles from "./home.module.css";

export function CampusEntry({ href }: { href: string }) {
  const entryRef = useRef<HTMLAnchorElement>(null);

  return (
    <>
      <a ref={entryRef} href={href} className={styles.campusLink} referrerPolicy="no-referrer">
        <School size={18} aria-hidden="true" />
        <span>校园版入口<small>需连接校园网</small></span>
        <ArrowRight size={16} aria-hidden="true" />
      </a>
      <AnnouncementDialog
        title="更新公告"
        description="校园版已完成迁移。连接校园网后，点击「校园版入口」继续使用。"
        decoration={
          <div className={styles.campusAnnouncementArt}>
            <School className={styles.campusAnnouncementSchool} strokeWidth={1.1} />
            <BookOpen className={styles.campusAnnouncementBook} strokeWidth={1.25} />
            <Network className={styles.campusAnnouncementNetwork} strokeWidth={1.3} />
          </div>
        }
        action={{ href, label: "校园版入口" }}
        returnFocusRef={entryRef}
      />
    </>
  );
}
