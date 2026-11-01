"use client";

import { useId, useState } from "react";
import { Shuffle } from "lucide-react";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, NativeSelect, TextInput } from "@/components/ui";
import type { Student } from "@/lib/session/types";
import { cn } from "@/lib/utils";
import presentationStyles from "./teacher-presentation.module.css";
import styles from "./teacher-random-picker.module.css";

type PickerStudent = Pick<Student, "id" | "name">;
type PickerScope = "entered" | "online";
const scopeLabels = { entered: "本场已进入", online: "当前在线" };

export function TeacherRandomPicker({ open, onOpenChange, students, onlineStudentIds, description }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  students: readonly PickerStudent[];
  onlineStudentIds: ReadonlySet<string>;
  description: string;
}) {
  const id = useId();
  const [scope, setScope] = useState<PickerScope>("entered");
  const [count, setCount] = useState("1");
  const [result, setResult] = useState<{ students: PickerStudent[]; scope: PickerScope; round: number }>();
  // Identity, rather than a display name, defines one candidate.
  const uniqueStudents = [...new Map(students.map(student => [student.id, student])).values()];
  const onlineStudents = uniqueStudents.filter(student => onlineStudentIds.has(student.id));
  const candidates = scope === "online" ? onlineStudents : uniqueStudents;
  const requestedCount = Number(count);
  const validCount = Number.isInteger(requestedCount) && requestedCount >= 1 && requestedCount <= candidates.length;

  function draw() {
    if (!validCount) return;
    const pool = [...candidates];
    // A partial Fisher-Yates shuffle gives each candidate the same chance,
    // without selecting anyone twice in this draw or changing the roster.
    for (let index = 0; index < requestedCount; index++) {
      const selected = index + Math.floor(Math.random() * (pool.length - index));
      [pool[index], pool[selected]] = [pool[selected], pool[index]];
    }
    setResult(previous => ({ students: pool.slice(0, requestedCount), scope, round: (previous?.round ?? 0) + 1 }));
  }

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className={cn(presentationStyles.dialog, styles.dialog)}>
      <DialogTitle>随机抽人</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
      <form className={styles.settings} onSubmit={event => { event.preventDefault(); draw(); }}>
        <label className={styles.field} htmlFor={`${id}-scope`}>抽取范围
          <NativeSelect id={`${id}-scope`} value={scope} onChange={event => setScope(event.target.value as PickerScope)}>
            <option value="entered">本场已进入（{uniqueStudents.length} 人）</option>
            <option value="online">当前在线（{onlineStudents.length} 人）</option>
          </NativeSelect>
        </label>
        <label className={styles.field} htmlFor={`${id}-count`}>抽取人数
          <TextInput id={`${id}-count`} type="number" inputMode="numeric" min={1} max={candidates.length || 1} step={1} required value={count}
            disabled={candidates.length === 0} aria-invalid={candidates.length > 0 && !validCount}
            aria-describedby={candidates.length > 0 && !validCount ? `${id}-error` : undefined}
            onChange={event => setCount(event.target.value)} />
        </label>
        <Button type="submit" disabled={!validCount}><Shuffle aria-hidden="true" size={18} />{result ? "重新抽取" : "开始抽取"}</Button>
        {candidates.length > 0 && !validCount ? <p className={styles.error} id={`${id}-error`} role="alert">请输入 1 到 {candidates.length} 之间的整数。</p> : null}
      </form>
      {candidates.length === 0 ? <p className={styles.empty} role="status">{scope === "online" ? "当前没有在线学生，可切换为“本场已进入”。" : "暂无学生进入本场课堂。"}</p> : null}
      {result ? <section className={styles.result} aria-label="抽取结果" aria-live="polite" aria-atomic="true">
        <p className={styles.summary}><span className="sr-only">第 {result.round} 轮，</span>{scopeLabels[result.scope]} · 抽中 {result.students.length} 人</p>
        <ul className={styles.names}>{result.students.map(student => <li key={student.id}>{student.name}</li>)}</ul>
      </section> : null}
    </DialogContent>
  </Dialog>;
}
