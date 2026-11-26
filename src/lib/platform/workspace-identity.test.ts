import { afterEach, expect, it, vi } from "vitest";
import { readWorkspaceIdentity } from "./workspace-identity";

afterEach(() => vi.unstubAllGlobals());

it("shares concurrent reads for the same role while allowing another component to unmount", async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const page = new AbortController();
  const navigation = new AbortController();
  const first = readWorkspaceIdentity("teacher", page.signal);
  const second = readWorkspaceIdentity("teacher", navigation.signal);
  page.abort();
  finish(Response.json({ user: { role: "admin" } }));
  await expect(first).rejects.toHaveProperty("name", "AbortError");
  await expect(second).resolves.toMatchObject({ ok: true, user: { role: "admin" } });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps roles separate and checks the next session after a completed request", async () => {
  const fetcher = vi.fn(async (url: string) => Response.json({ user: { role: url.includes("student") ? "student" : "teacher" } }));
  vi.stubGlobal("fetch", fetcher);
  const { signal } = new AbortController();
  const [teacher, student] = await Promise.all([readWorkspaceIdentity("teacher", signal), readWorkspaceIdentity("student", signal)]);
  expect([teacher.user?.role, student.user?.role]).toEqual(["teacher", "student"]);
  await readWorkspaceIdentity("teacher", signal);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
