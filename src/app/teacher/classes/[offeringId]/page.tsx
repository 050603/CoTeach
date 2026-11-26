import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { getTeacherOfferingDetail } from "@/lib/platform/repository";
import TeacherClassEditor from "./class-editor";

export default async function TeacherClassPage({ params }: { params: Promise<{ offeringId: string }> }) {
  const { offeringId } = await params;
  const request = new Request("http://localhost/teacher/classes", { headers: await headers() });
  const auth = await authenticateRequest(request, "teacher").catch(() => null);
  const initialOffering = auth && !("response" in auth)
    ? await getTeacherOfferingDetail(auth.claims, offeringId).catch(() => undefined)
    : undefined;
  return <TeacherClassEditor key={offeringId} initialOffering={initialOffering} />;
}
