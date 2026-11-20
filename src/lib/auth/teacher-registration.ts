import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./password-policy";

const usernamePattern = /^[a-z0-9._-]+$/;
export const TEACHER_USERNAME_HINT = "3–64 位字母、数字、点、下划线或连字符";

export const ORGANIZATION_JOIN_KEY_MIN_LENGTH = 6;
export const ORGANIZATION_JOIN_KEY_MAX_LENGTH = 32;
export const ORGANIZATION_JOIN_KEY_PATTERN = `[A-Za-z0-9]{${ORGANIZATION_JOIN_KEY_MIN_LENGTH},${ORGANIZATION_JOIN_KEY_MAX_LENGTH}}`;
export const ORGANIZATION_JOIN_KEY_HINT = "请输入 6–32 位字母或数字，区分大小写。";
export const organizationJoinKeySchema = z.string().trim().regex(
  new RegExp(`^${ORGANIZATION_JOIN_KEY_PATTERN}$`), ORGANIZATION_JOIN_KEY_HINT,
);

export const TeacherUsernameSchema = z.string().trim()
  .min(3, "账号至少需要 3 个字符")
  .max(64, "账号不能超过 64 个字符")
  .transform((value) => value.toLowerCase())
  .refine((value) => usernamePattern.test(value), { message: "账号只能包含字母、数字、点、下划线和连字符" });

export const TeacherApplicationDetailsSchema = z.object({
  displayName: z.string().trim()
    .min(1, "请输入姓名")
    .max(80, "姓名不能超过 80 个字符")
    .transform((value) => value.normalize("NFC")),
  school: z.string().trim().min(1, "请输入学校或单位").max(160, "学校或单位不能超过 160 个字符"),
  contact: z.string().trim().min(1, "请输入联系方式").max(160, "联系方式不能超过 160 个字符"),
});

const organizationSelection = {
  organizationId: z.string().uuid("请选择有效的组织").optional(),
  // Previously issued keys may have punctuation. The manual setup rule only applies to new keys.
  joinKey: z.string().trim().min(1, "请输入组织加入密钥").max(128, "密钥过长，请核对后重试").optional(),
};

export const TeacherRegistrationCheckSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("organization"), ...organizationSelection }).strict(),
  z.object({ action: z.literal("username"), username: TeacherUsernameSchema }).strict(),
]);

export const TeacherRegistrationSchema = TeacherApplicationDetailsSchema.extend({
  ...organizationSelection,
  username: TeacherUsernameSchema,
  password: z.string()
    .min(PASSWORD_MIN_LENGTH, `密码至少需要 ${PASSWORD_MIN_LENGTH} 个字符`)
    .max(PASSWORD_MAX_LENGTH, `密码不能超过 ${PASSWORD_MAX_LENGTH} 个字符`),
  confirmPassword: z.string(),
})
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "两次输入的密码不一致",
  })
  .refine((value) => !value.joinKey || Boolean(value.organizationId), {
    path: ["organizationId"],
    message: "请选择要加入的组织",
  });

export type TeacherRegistrationInput = z.infer<typeof TeacherRegistrationSchema>;
