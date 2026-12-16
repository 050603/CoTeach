"use client";

import { Suspense, useState } from "react";
import { browserAppUrl, campusGatewayPrefix } from "@/lib/browser/campus-path";
import { GATEWAY_SESSION_ERROR, GATEWAY_ORIGIN_ERROR } from "@/lib/browser/campus-gateway";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Eye, EyeOff, Lock, User } from "lucide-react";
import { TeacherAuthShell } from "@/components/platform/teacher-auth-shell";
import { useFormReady } from "@/hooks/use-form-ready";
import { normalizeTeacherRedirect } from "./login-navigation";

function TeacherLoginPageContent() {
  const formReady = useFormReady();
  const search = useSearchParams();
  const redirect = normalizeTeacherRedirect(search.get("redirect"));
  const sessionExpired = search.get("reason") === "session-expired";
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applicationBlocked, setApplicationBlocked] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    const form = new FormData(e.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
    if (!username || !password) {
      setError("请输入教师账号和密码");
      return;
    }
    setError(null);
    setApplicationBlocked(false);
    setSubmitting(true);
    try {
      const res = await fetch("/api/platform/auth/teacher-login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(campusGatewayPrefix() && data?.code === "CSRF_REJECTED" ? GATEWAY_ORIGIN_ERROR : data?.message ?? "登录失败");
        setApplicationBlocked(data?.code === "TEACHER_PENDING" || data?.code === "TEACHER_REJECTED");
        return;
      }
      const sessionResponse = await fetch("/api/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
        headers: { "X-OpenPBL-Role": "teacher" },
      });
      const session = await sessionResponse.json().catch(() => null);
      if (campusGatewayPrefix() && (!sessionResponse.ok || !data?.user?.id || session?.user?.sub !== data.user.id)) {
        setError(GATEWAY_SESSION_ERROR);
        return;
      }
      if (!sessionResponse.ok || !["teacher", "admin"].includes(session?.user?.role)) {
        setError("浏览器未能保存登录状态。请允许本站使用 Cookie，并确认通过 HTTPS 地址访问后重试。");
        return;
      }
      window.location.replace(browserAppUrl(redirect));
    } catch (err) {
      setError(err instanceof Error ? err.message : "网络错误,请重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <TeacherAuthShell
      mode="login"
      title="教师登录"
    >
      <div className="pbl-auth-form-stack">
        {sessionExpired ? <p role="status" className="pbl-auth-notice pbl-auth-notice-warning">原登录状态已失效，请重新登录。</p> : null}

        <form method="post" className="pbl-auth-fields" onSubmit={onSubmit}>
          <label className="pbl-auth-field">
            <span>账号</span>
            <div className="pbl-auth-input-wrap" data-pbl-focus-surface>
              <User
                aria-hidden="true"
                className="pbl-auth-input-icon"
                size={16}
              />
              <input
                autoComplete="username"
                className="pbl-auth-input"
                name="username"
                placeholder="教师账号"
                required
                type="text"
              />
            </div>
          </label>

          <label className="pbl-auth-field">
            <span>密码</span>
            <div className="pbl-auth-input-wrap" data-pbl-focus-surface>
              <Lock
                aria-hidden="true"
                className="pbl-auth-input-icon"
                size={16}
              />
              <input
                className="pbl-auth-input"
                autoComplete="current-password"
                name="password"
                placeholder="密码"
                required
                type={showPassword ? "text" : "password"}
              />
              <button
                className="pbl-flat-button pbl-auth-password-toggle"
                type="button"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />}
              </button>
            </div>
          </label>

          {error ? (
            <p className="pbl-auth-error" role="alert">
              {error}
            </p>
          ) : null}
          {applicationBlocked ? <Link className="pbl-auth-inline-action" href="/teacher/register?mode=status">查看审核状态或修改申请资料</Link> : null}

          <button
            className="pbl-auth-primary"
            disabled={!formReady || submitting}
            type="submit"
          >
            <span>{submitting ? "登录中..." : "登录"}</span>
            <ArrowRight aria-hidden="true" size={18} />
          </button>
        </form>

        <div className="pbl-auth-form-footer">
          首次使用，还没有教师账号？
          <Link
            href="/teacher/register"
          >
            注册教师账号
          </Link>
        </div>
      </div>
    </TeacherAuthShell>
  );
}

export default function TeacherLoginPage() {
  return (
    <Suspense fallback={<main className="pbl-platform-page grid min-h-screen place-items-center text-sm text-[var(--pbl-text-muted)]">正在打开教师登录…</main>}>
      <TeacherLoginPageContent />
    </Suspense>
  );
}
