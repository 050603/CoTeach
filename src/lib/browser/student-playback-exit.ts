const players = new Set<() => Promise<void>>();

export function registerStudentPlaybackExit(save: () => Promise<void>) {
  players.add(save);
  return () => { players.delete(save); };
}

/** Callbacks pause and enqueue synchronously. Bound the wait for connectivity
 * so an offline classroom can never prevent a shared computer from logging out. */
export async function saveStudentPlaybackBeforeExit() {
  if (!players.size) return;
  const saves = Array.from(players, save => save());
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(saves),
      new Promise<void>(resolve => { timeout = setTimeout(resolve, 1500); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
