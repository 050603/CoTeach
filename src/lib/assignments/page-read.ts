// A slow first read must survive a polling interval. Only GETs use this deadline,
// never a mutation whose server-side outcome would be unknown after cancellation.
export async function readAssignmentPage<T>(controller: AbortController, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("读取作业超时，请检查网络后重试。"));
          controller.abort();
        }, 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
