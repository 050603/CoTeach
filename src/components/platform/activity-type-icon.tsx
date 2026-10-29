import {
  CircleHelp,
  ClipboardCheck,
  FileText,
  Layers3,
  Link2,
  ListTodo,
  NotebookPen,
  Presentation,
  type LucideIcon,
} from "lucide-react";

const icons: Record<string, LucideIcon> = {
  classroom: Presentation,
  resource: FileText,
  form: ListTodo,
  quiz: CircleHelp,
  assignment: NotebookPen,
  posttest: ClipboardCheck,
  link: Link2,
};

/** Decorative: the adjacent task type or resource description supplies the label. */
export function ActivityTypeIcon({ type, className = "" }: { type: string; className?: string }) {
  const kind = type.toLowerCase();
  const knownType = Object.hasOwn(icons, kind);
  const Icon = knownType ? icons[kind] : Layers3;

  return (
    <span
      aria-hidden="true"
      className={`pbl-activity-type-icon ${className}`.trim()}
      data-activity-type={knownType ? kind : "other"}
    >
      <Icon size={24} strokeWidth={1.8} />
    </span>
  );
}
