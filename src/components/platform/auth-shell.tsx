import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { BrandScene } from "@/components/brand/brand-scene";
import { CoTeachLogo } from "@/components/brand/coteach-logo";
import styles from "./auth-shell.module.css";

type AuthRole = "teacher" | "student";
type AuthMode = "login" | "register";

const ROLE_CONTENT = {
  teacher: {
    counterpart: "学生入口",
    counterpartHref: "/student/login",
  },
  student: {
    counterpart: "教师入口",
    counterpartHref: "/teacher/login",
  },
} as const;

export function AuthShell({
  children,
  description,
  mode,
  role,
  showModeSwitch = true,
  title,
}: {
  children: ReactNode;
  description?: string;
  mode?: AuthMode;
  role: AuthRole;
  showModeSwitch?: boolean;
  title: string;
}) {
  const content = ROLE_CONTENT[role];

  return (
    <main
      className={`${styles.shell} pbl-auth-scene pbl-auth-scene-${role}`}
      data-mode={mode ?? "reset"}
      data-role={role}
    >
      <div aria-hidden="true" className={styles.atmosphere} />

      <header className="pbl-auth-header">
        <Link aria-label="返回 CoTeach 首页" className="pbl-auth-brand" href="/">
          <CoTeachLogo variant="horizontalSolid" height={31} priority />
        </Link>
        <nav aria-label="身份入口" className="pbl-auth-header-actions">
          <Link className="pbl-auth-counterpart" href={content.counterpartHref}>
            {content.counterpart}
            <ArrowUpRight aria-hidden="true" size={15} />
          </Link>
          <Link className="pbl-auth-home" href="/">
            <ArrowLeft aria-hidden="true" size={16} />
            返回首页
          </Link>
        </nav>
      </header>

      <div className="pbl-auth-stage">
        <section className="pbl-auth-visual" aria-label="CoTeach 品牌">
          <BrandScene className={styles.brandScene} variant="auth" role={role} />
          <div className="pbl-auth-brand-caption">
            <p className={styles.positioning}>AI 协同教学平台</p>
            <p className="pbl-auth-brand-motto">共同教 · 共同学 · 共同创造</p>
          </div>
        </section>

        <section className={`pbl-auth-content${mode ? ` pbl-auth-content-${mode}` : ""}`}>
          {mode && showModeSwitch ? (
            <nav aria-label={`${role === "teacher" ? "教师" : "学生"}账号`} className="pbl-auth-mode-switch">
              {(["login", "register"] as const).map((value) => (
                <Link
                  aria-current={mode === value ? "page" : undefined}
                  className="pbl-choice text-[var(--pbl-text-muted)]"
                  href={`/${role}/${value}`}
                  key={value}
                >
                  {value === "login" ? "登录" : "注册"}
                </Link>
              ))}
            </nav>
          ) : null}

          <div className="pbl-auth-title">
            <h1>{title}</h1>
            {description ? <div>{description}</div> : null}
          </div>

          <div className="pbl-auth-body">{children}</div>
        </section>
      </div>
    </main>
  );
}
