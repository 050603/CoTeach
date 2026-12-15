import { AssignmentEditor } from "@/components/assignments/editor";

export default async function NewAssignmentPage({ searchParams }: {
  searchParams: Promise<{ offeringId?: string | string[]; chapterId?: string | string[] }>;
}) {
  const { offeringId, chapterId } = await searchParams;
  return <AssignmentEditor key={`${offeringId}:${chapterId}`}
    offeringId={typeof offeringId === "string" ? offeringId : ""}
    chapterId={typeof chapterId === "string" ? chapterId : ""} />;
}
