/** Teacher capabilities include administrators; identity remains unchanged. */
export function isTeacherRole(role: unknown): role is "teacher" | "admin" {
  return role === "teacher" || role === "admin";
}

export function isAdminRole(role: unknown): role is "admin" {
  return role === "admin";
}
