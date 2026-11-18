import Link from "next/link";

export function CourseGenerationFailureNotice({ courseId, message }: { courseId: string; message: string }) {
  return <div role="alert" className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-x-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm leading-6 text-red-900">
    <p>{message}</p>
    <Link className="inline-flex min-h-11 items-center font-semibold underline" href={`/teacher/prepare/${encodeURIComponent(courseId)}/verify`}>查看生成状态</Link>
  </div>;
}
