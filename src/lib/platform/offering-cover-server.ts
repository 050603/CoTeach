import { isAdminRole } from "@/lib/auth/roles";
import { randomUUID } from "node:crypto";
import type { AuthClaims } from "@/lib/auth/session";
import {
  generateCourseCoverImageOnServer,
  persistUploadedCourseCover,
} from "@/lib/course-cover-server";
import { prisma } from "@/lib/db/client";
import { requireTeacherUser } from "./access";
import { OFFERING_COVER_MEDIA_PREFIX } from "./classroom-cover";
import { PlatformError, updateOffering } from "./repository";

async function ownedOffering(claims: AuthClaims, offeringId: string) {
  const teacher = await requireTeacherUser(claims);
  const offering = await prisma.courseOffering.findUnique({
    where: { id: offeringId },
    select: { id: true, name: true, description: true, term: true, settings: true, version: true },
  });
  if (!offering) throw new PlatformError("NOT_FOUND", "教学班不存在", 404);
  const owns = await prisma.courseTeacher.findFirst({
    where: { offeringId, userId: teacher.id },
    select: { id: true },
  });
  if (!isAdminRole(teacher.role) && !owns) throw new PlatformError("FORBIDDEN", "无权操作该教学班", 403);
  return offering;
}

async function persistOfferingCover(
  claims: AuthClaims,
  offering: Awaited<ReturnType<typeof ownedOffering>>,
  coverImageUrl: string,
) {
  return updateOffering(claims, offering.id, {
    coverImageUrl,
    version: offering.version,
  });
}

export async function generateOfferingCoverImage(
  claims: AuthClaims,
  offeringId: string,
  signal?: AbortSignal,
) {
  const offering = await ownedOffering(claims, offeringId);

  const coverImageUrl = await generateCourseCoverImageOnServer(
    {
      coverKind: "course",
      name: offering.name,
      summary: offering.description ?? undefined,
      term: offering.term ?? undefined,
      outline: offering.settings && typeof offering.settings === "object" && !Array.isArray(offering.settings)
        && typeof offering.settings.outline === "string"
        ? offering.settings.outline
        : undefined,
    },
    `${OFFERING_COVER_MEDIA_PREFIX}${offering.id}`,
    signal,
    `course-cover-v${offering.version + 1}-${randomUUID()}`,
  );
  return persistOfferingCover(claims, offering, coverImageUrl);
}

export async function uploadOfferingCoverImage(
  claims: AuthClaims,
  offeringId: string,
  file: File,
) {
  const offering = await ownedOffering(claims, offeringId);
  const coverImageUrl = await persistUploadedCourseCover(
    file,
    `${OFFERING_COVER_MEDIA_PREFIX}${offering.id}`,
    `course-cover-upload-v${offering.version + 1}-${randomUUID()}`,
  );
  return persistOfferingCover(claims, offering, coverImageUrl);
}
