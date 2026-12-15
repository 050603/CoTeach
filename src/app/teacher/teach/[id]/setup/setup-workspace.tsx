"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import { browserAppUrl } from "@/lib/browser/campus-path";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  History,
  PlayCircle,
  RefreshCw,
  Users,
} from "lucide-react";
import { PreparationShell, preparationThemeClassName } from "@/components/teacher/preparation-shell";
import { InviteCodeCard } from "@/components/invite-code-card";
import { Card, Pill, PrimaryButton, SaveStatus } from "@/components/ui";
import { useSession, useCourse, useHydrated } from "@/lib/session/store";
import { useCoursePresence } from "@/hooks/use-course-presence";
import { getNewSystemCourseReadiness } from "@/lib/classroom/new-system-course";
import { courseDetailHref, sharedCourseHref } from "@/lib/courses/preparation-navigation";
import { isAdvisoryCourseReadinessCheck } from "@/lib/course-quality-review/teacher-review";
import { MakeArtifactModeSetting } from "@/components/teacher/make-artifact-mode-setting";
import { DocumentContentMonitorSetting } from "@/components/teacher/document-content-monitor-setting";
import { EvaluationSetupEntry } from "@/components/evaluation/teacher-evaluation";
import { useUnsavedNavigation } from "@/hooks/use-unsaved-navigation";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export default function TeachSetupWorkspace({ activityId, offeringId, templateVersionId, templateId }: { activityId: string; offeringId: string; templateVersionId: string; templateId: string }) {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, startTeaching, updateCourse, flushSaves, retrySave, saveState, lastSavedAt } = useSession();
  const course = useCourse(params?.id);
  const hydrated = useHydrated();
  const presence = useCoursePresence({
    courseId: course?.id,
    role: "teacher",
    enabled: course?.status === "teaching",
  });

  const existing = course?.classConfig;
  const [configuration, setConfiguration] = useState(() => ({
    courseId: course?.id,
    total: existing?.totalStudents ?? 32,
    savedTotal: existing?.totalStudents ?? 32,
    state: "saved" as "saved" | "saving" | "error",
  }));
  const totalStudents = configuration.total;
  const configurationDirty = totalStudents !== configuration.savedTotal;
  const configurationSaving = configuration.state === "saving";
  const submittedConfiguration = useRef(false);
  const [pendingNavigation, setPendingNavigation] = useState<{ proceed: () => void } | null>(null);
  const allowNavigation = useUnsavedNavigation({
    dirty: configurationDirty || configurationSaving || configuration.state === "error",
    navigate: (href) => router.push(href),
    onRequest: setPendingNavigation,
  });
  const [starting, setStarting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [startError, setStartError] = useState<string>();

  // Other setup controls also update the session. Keep a local unsaved headcount
  // through those updates, and adopt incoming counts only while this draft is clean.
  useEffect(() => {
    const total = existing?.totalStudents ?? 32;
    setConfiguration((current) => {
      if (current.courseId === course?.id && (current.total !== current.savedTotal || current.state !== "saved")) return current;
      return { courseId: course?.id, total, savedTotal: total, state: "saved" };
    });
  }, [course?.id, existing?.totalStudents]);

  const inviteCode = course?.inviteCode;
  const isTeaching = course?.status === "teaching";
  const readinessChecks = course ? getNewSystemCourseReadiness(course) : [];
  const readinessBlockers = readinessChecks.filter((check) => !check.ok && !isAdvisoryCourseReadinessCheck(check.id));
  const readinessDiagnostics = readinessChecks.filter((check) => !check.ok && isAdvisoryCourseReadinessCheck(check.id));

  if (!hydrated) {
    return (
      <PreparationShell backHref={`/teacher/classes/${encodeURIComponent(offeringId)}`} backLabel="返回教学班" role="teacher" userName={user.name} variant="bare">
        <div className="grid place-items-center py-20 text-stone-500">加载中…</div>
      </PreparationShell>
    );
  }

  if (!course) {
    return (
      <PreparationShell backHref={`/teacher/classes/${encodeURIComponent(offeringId)}`} backLabel="返回教学班" role="teacher" userName={user.name} variant="bare">
        <div className="grid place-items-center py-20 text-stone-500">
          未找到课程。
          <Link className="mt-4 text-blue-700 hover:underline" href={`/teacher/classes/${offeringId}`}>
            返回课程列表
          </Link>
        </div>
      </PreparationShell>
    );
  }

  async function start() {
    if (!course || starting || configurationSaving) return;
    setStartError(undefined);
    setStarting(true);
    try {
      if (!await saveConfiguration("配置尚未保存，请重试")) return;
      const code = startTeaching(course.id, {
        groupMode: "solo",
        totalStudents: Math.max(1, Number(totalStudents) || 1),
        perGroup: 1,
        crossClass: false,
      });
      if (!await flushSaves()) throw new Error("开始课堂未保存，请重试");
      allowNavigation(() => router.push(`/teacher/teach/${course.id}/classroom`));
      return code;
    } catch (error) {
      setStartError(error instanceof Error ? error.message : "课程尚未准备完成");
    } finally { setStarting(false); }
  }

  async function handleRestart() {
    if (!course || restarting) return;
    setRestarting(true);
    setStartError(undefined);
    try {
      const response = await fetch(`/api/platform/activities/${activityId}/instance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ templateVersionId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "无法创建新场次");
      window.location.assign(new URL(browserAppUrl(`/teacher/teach/${data.instance.id}/setup`), window.location.origin).href);
    } catch (error) { setStartError(error instanceof Error ? error.message : "无法创建新场次"); }
    finally { setRestarting(false); }
  }

  async function saveConfiguration(failureMessage = "配置保存失败，请重试") {
    if (!course || configurationSaving) return false;
    const total = Math.max(1, Math.trunc(totalStudents) || 1);
    setStartError(undefined);
    setConfiguration((current) => ({ ...current, state: "saving" }));
    try {
      // Flush the shared session queue as well: the other setup controls retain
      // their existing save boundary, and failed requests must settle before retry.
      if (saveState === "error" || configuration.state === "error") await retrySave();
      if (configurationDirty || submittedConfiguration.current) {
        submittedConfiguration.current = true;
        updateCourse(course.id, { classConfig: { groupMode: "solo", totalStudents: total, perGroup: 1, crossClass: false } });
      }
      if (!await flushSaves()) throw new Error(failureMessage);
      submittedConfiguration.current = false;
      setConfiguration((current) => ({ ...current, total, savedTotal: total, state: "saved" }));
      return true;
    } catch (error) {
      setConfiguration((current) => ({ ...current, state: "error" }));
      setStartError(error instanceof Error ? error.message : failureMessage);
      return false;
    }
  }

  async function enterClassroom() {
    if (!course || starting || configurationSaving) return;
    setStarting(true);
    try {
      if (await saveConfiguration("课堂尚未保存，请重试")) allowNavigation(() => router.push(`/teacher/teach/${course.id}/classroom`));
    } finally { setStarting(false); }
  }

  async function resolveNavigation(save: boolean) {
    if (!pendingNavigation || configurationSaving || !course) return;
    if (save) {
      if (!await saveConfiguration()) return;
    } else if (submittedConfiguration.current) {
      // A failed write can already exist in the shared retry queue. Settle it,
      // then restore the saved count before leaving, so a later retry cannot
      // apply the discarded value to this classroom.
      setConfiguration((current) => ({ ...current, state: "saving" }));
      try {
        await retrySave();
        if (!await flushSaves()) throw new Error("尚未恢复已保存的配置，请重试");
        updateCourse(course.id, { classConfig: { groupMode: "solo", totalStudents: configuration.savedTotal, perGroup: 1, crossClass: false } });
        if (!await flushSaves()) throw new Error("尚未恢复已保存的配置，请重试");
        submittedConfiguration.current = false;
      } catch (error) {
        setConfiguration((current) => ({ ...current, state: "error" }));
        setStartError(error instanceof Error ? error.message : "配置恢复失败，请重试");
        return;
      }
    }
    const { proceed } = pendingNavigation;
    setPendingNavigation(null);
    setConfiguration((current) => ({ ...current, total: save ? current.total : current.savedTotal, state: "saved" }));
    allowNavigation(proceed);
  }

  return (
    <PreparationShell
      backHref={`/teacher/classes/${encodeURIComponent(offeringId)}`}
      backLabel="返回教学班"
      role="teacher"
      userName={user.name}
      variant="bare"
    >
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-stone-200 py-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">开课设置</h1>
          <p className="mt-1 break-words text-sm text-stone-600">{course.name} · {course.subject} · {course.grade}</p>
        </div>
        <section aria-label="课堂入口" className="w-full sm:w-auto sm:min-w-60">
          {isTeaching ? (
            <PrimaryButton
              className="h-12 w-full text-base"
              disabled={starting || configurationSaving}
              onClick={() => void enterClassroom()}
              type="button"
            >
              <PlayCircle size={18} /> 进入教室
            </PrimaryButton>
          ) : (
            <PrimaryButton
              className="h-12 w-full text-base"
              disabled={starting || configurationSaving || course.status === "finished" || readinessBlockers.length > 0}
              onClick={start}
              type="button"
            >
              <PlayCircle size={18} /> {starting ? "正在开始…" : course.status === "finished" ? "本场课堂已结束" : "开始课堂"}
            </PrimaryButton>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-stone-500">
            <span>{isTeaching ? "课堂已开启" : course.status === "finished" ? "学习记录已保留" : readinessBlockers.length ? `还需完成 ${readinessBlockers.length} 项准备` : "开始后学生即可进入"}</span>
            <SaveStatus state={configurationSaving ? "saving" : configuration.state === "error" || saveState === "error" ? "error" : configurationDirty ? "unsaved" : saveState}
              lastSavedAt={lastSavedAt} onRetry={() => void saveConfiguration()} />
          </div>
          {startError ? <p className="mt-2 max-w-sm text-sm font-semibold text-red-700" role="alert">{startError}</p> : null}
        </section>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
        <div className="space-y-5">
          {readinessBlockers.length > 0 ? (
            <Card className="border-amber-200 bg-amber-50/70">
              <h2 className="text-lg font-bold text-amber-950">开课前还需完成 {readinessBlockers.length} 项</h2>
              <ul className="mt-3 space-y-2 text-sm leading-6 text-amber-900">
                {readinessBlockers.map((check) => (
                  <li key={check.id}>• {check.label}：{check.message}</li>
                ))}
              </ul>
              <Link
                className="mt-4 inline-flex h-10 items-center rounded-[7px] bg-amber-900 px-4 text-sm font-bold text-white hover:bg-amber-800"
                href={course.platformContext?.libraryReuse ? sharedCourseHref(templateId, "mine")
                  : courseDetailHref(templateId, { view: readinessBlockers.some((check) => check.id === "teacher-review") ? "checks" : undefined })}
              >
                返回课程详情
              </Link>
            </Card>
          ) : null}
          {readinessDiagnostics.length > 0 ? (
            <Card className="border-amber-200 bg-amber-50/70">
              <h2 className="text-lg font-bold text-amber-950">课程核对提示</h2>
              <p className="mt-1 text-sm text-amber-900">以下提示保留供授课时参考，不阻断开课。</p>
              <ul className="mt-3 space-y-2 text-sm leading-6 text-amber-900">
                {readinessDiagnostics.map((check) => <li key={check.id}>• {check.label}：{check.message}</li>)}
              </ul>
            </Card>
          ) : null}
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h2 className="text-xl font-bold">课堂阶段</h2>
              {course.status !== "finished" ? <MakeArtifactModeSetting course={course} /> : null}
              <EvaluationSetupEntry course={course} />
            </div>
            <div className="mt-4 space-y-3">
              {course.stages.length === 5 ? <p className="text-sm leading-6 text-stone-600">项目启动、成果汇报采用轻量资源授课；知识讲授采用分节学习、小测与助教讲解；项目实践的成果形式由教师统一设置。{course.evaluationContractVersion === 2 ? "项目评价包含自评、互评与教师定评；AI 过程评价贯穿学习与实践。前后测在实验拓展中独立配置和开放。" : "后测题目在实验模式中配置。"}</p> : null}
              <div className="grid gap-2 sm:grid-cols-5">
                {course.stages.map((stage, index) => <div className="rounded-[8px] border border-blue-100 bg-blue-50/70 p-3" key={stage.key}><span className="text-xs font-black text-blue-700">阶段 {index + 1}</span><p className="mt-1 text-sm font-bold text-stone-900">{stage.label}</p></div>)}
              </div>
            </div>
          </Card>

          <Card>
            <h2 className="text-xl font-bold">人数与配置</h2>
            <div className="mt-4"><DocumentContentMonitorSetting course={course} scope="classroom" /></div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-2 block text-sm font-semibold text-stone-700">
                  班级总人数
                </span>
                <input
                  className="h-11 w-full rounded-[6px] border border-stone-300 px-4 outline-none focus:border-blue-500"
                  disabled={course.status === "finished" || configurationSaving || starting}
                  min={1}
                  onChange={(e) => setConfiguration((current) => ({ ...current, total: Math.max(1, Math.trunc(Number(e.target.value)) || 1) }))}
                  type="number"
                  value={totalStudents}
                />
              </label>
              <div>
                <span className="mb-2 block text-sm font-semibold text-stone-700">
                  预计个人项目数
                </span>
                <div className="flex h-11 items-center rounded-[6px] border border-stone-200 bg-stone-50 px-4 text-base font-bold text-stone-700">
                  <Users className="mr-2 text-stone-400" size={18} /> {totalStudents} 个
                </div>
              </div>
            </div>
            {course.status !== "finished" ? <PrimaryButton className="mt-4" onClick={() => void saveConfiguration()} disabled={configurationSaving || starting || saveState === "saving"}>保存配置</PrimaryButton> : null}
            <p className="mt-4 text-sm leading-6 text-stone-500">每位加入课堂的学生都会自动获得一个私有项目空间。</p>
          </Card>

          <Card>
            <h2 className="text-xl font-bold">课程信息确认</h2>
            <dl className="mt-3 grid grid-cols-2 gap-y-3 text-sm">
              <div>
                <dt className="text-stone-500">课程</dt>
                <dd className="mt-0.5 font-semibold">{course.name}</dd>
              </div>
              <div>
                <dt className="text-stone-500">学科 / 年级</dt>
                <dd className="mt-0.5 font-semibold">
                  {course.subject} · {course.grade}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">课时</dt>
                <dd className="mt-0.5 font-semibold">{course.hours}</dd>
              </div>
              <div>
                <dt className="text-stone-500">阶段数</dt>
                <dd className="mt-0.5 font-semibold">{course.stages.length}</dd>
              </div>
            </dl>
          </Card>
        </div>

        <aside className="space-y-5">
          {inviteCode ? (
            <InviteCodeCard
              code={inviteCode}
              hint={
                isTeaching
                  ? "教学班邀请码，学生加入课程后进入本课堂"
                  : "教学班邀请码；课堂开始后学生可进入本场次"
              }
              
            />
          ) : (
            <Card>
              <h2 className="text-lg font-bold">邀请码</h2>
              <p className="mt-3 text-sm leading-7 text-stone-600">
                学生通过教学班加入课程。请在课程的邀请与访问页面设置邀请码。
              </p>
            </Card>
          )}

          <Card>
            <h2 className="text-lg font-bold">在线学生</h2>
            <div className="mt-3 flex items-center gap-2 text-sm text-stone-500">
              <Users className="text-stone-400" size={16} />
              {isTeaching
                ? `当前 ${course.students.filter((student) => presence.onlineStudentIds.has(student.id)).length} 人在线（共 ${course.students.length} 人加入）`
                : "课堂尚未开始"}
            </div>
            {isTeaching && course.students.length > 0 ? (
              <ul className="mt-3 max-h-56 space-y-2 overflow-auto">
                {course.students.map((s) => {
                  const online = presence.onlineStudentIds.has(s.id);
                  return (
                    <li
                      className="flex items-center gap-2 rounded-[6px] border border-stone-200 bg-white px-3 py-2"
                      key={s.id}
                    >
                      <span className="relative">
                        <span className="grid h-7 w-7 place-items-center rounded-full bg-blue-50 text-xs font-bold text-blue-700">
                          {s.name.slice(0, 1)}
                        </span>
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${online ? "bg-green-500" : "bg-stone-300"}`}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="flex-1 text-sm font-semibold">
                        {s.name}
                      </span>
                      {online ? (
                        <Pill tone="green">在线</Pill>
                      ) : (
                        <Pill tone="gray">离线</Pill>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </Card>

          {(course.status === "finished") && (
            <Card>
              <h2 className="text-lg font-bold">再次授课与学习记录</h2>
              <p className="mt-2 text-sm leading-6 text-stone-600">
                再次授课会使用同一已发布教案创建新的待授课场次，当前课堂及学生学习记录完整保留。教学班邀请码继续有效。
              </p>
              <button
                className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-[6px] border border-amber-300 bg-amber-50 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={restarting}
                onClick={handleRestart}
                type="button"
              >
                <RefreshCw size={16} className={restarting ? "animate-spin" : ""} />
                {restarting ? "正在创建…" : "再次授课"}
              </button>
              <Link
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[6px] border border-stone-200 bg-white text-sm font-semibold text-stone-700 transition hover:bg-stone-50"
                href={`/teacher/classrooms/${course.id}`}
              >
                <History size={16} />
                查看课堂学习记录
              </Link>
            </Card>
          )}
        </aside>
      </div>
      <Dialog open={pendingNavigation !== null} onOpenChange={(open) => { if (!open && !configurationSaving) setPendingNavigation(null); }}>
        <DialogContent className={preparationThemeClassName}>
          <DialogHeader><DialogTitle>保存当前修改后再离开？</DialogTitle><DialogDescription>班级人数有未保存的修改。选择保存、放弃修改或继续留在当前页面。</DialogDescription></DialogHeader>
          {startError ? <p role="alert" className="text-sm text-red-700">{startError}</p> : null}
          <DialogFooter>
            <button className="min-h-11 rounded-[8px] px-4 text-sm text-stone-600" disabled={configurationSaving} onClick={() => setPendingNavigation(null)} type="button">取消</button>
            <button className="min-h-11 rounded-[8px] border border-stone-300 px-4 text-sm text-stone-800" disabled={configurationSaving} onClick={() => void resolveNavigation(false)} type="button">放弃修改</button>
            <button className="min-h-11 rounded-[8px] bg-[var(--pbl-teacher)] px-4 text-sm font-medium text-white" disabled={configurationSaving} onClick={() => void resolveNavigation(true)} type="button">保存并继续</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PreparationShell>
  );
}
