export type StructuredModelAttempt = {
  raw: string; sha256: string; attempt: number;
  validation: "received" | "valid" | "invalid-json" | "invalid-schema";
};
