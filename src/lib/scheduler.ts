import { getSettings } from "./settings";
import { ensureReady, isStale, runSync } from "./sync";
import { backfillBriefs } from "./brief";
import { kickBackfill } from "./translate";

const state = globalThis as unknown as {
  flowSchedulerStarted?: boolean;
  flowSchedulerTimer?: ReturnType<typeof setInterval>;
};

export function startScheduler(): void {
  if (state.flowSchedulerStarted) return;
  state.flowSchedulerStarted = true;
  void boot();
}

async function boot(): Promise<void> {
  try {
    await ensureReady();
    void backfillBriefs().catch((error: unknown) => {
      console.error("flow-radar brief boot failed", error instanceof Error ? error.message : error);
    });
    kickBackfill();
    void runSync("boot");
  } catch (error) {
    console.error("flow-radar boot failed", error instanceof Error ? error.message : error);
  }
  state.flowSchedulerTimer = setInterval(() => {
    void tick();
  }, 60_000);
}

async function tick(): Promise<void> {
  try {
    await getSettings();
    if (await isStale()) await runSync("interval");
  } catch (error) {
    console.error("flow-radar tick failed", error instanceof Error ? error.message : error);
  }
}
