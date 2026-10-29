import type { Stage } from "@/lib/session/types";

/** Local teacher display state; never persisted to the shared classroom. */
export type TeacherPresentationMode = "workspace" | "teaching" | "analytics";

export type TeacherPresentationView = Exclude<TeacherPresentationMode, "workspace"> | "student-work" | "classroom-review" | "evaluation";

export function defaultTeacherPresentationView(stage?: Pick<Stage, "key">, evaluationContractVersion?: number): TeacherPresentationView {
  if (stage?.key === "reflection" && evaluationContractVersion === 2) return "evaluation";
  return stage?.key === "ai-learning" ? "analytics" : "teaching";
}
