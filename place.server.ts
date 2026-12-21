import { homedir, platform } from "node:os";
import { join } from "node:path";

export type Place = {
  platform: string;
  home: string;
  env: Record<string, string | undefined>;
  uid: number;
  /** Where the system's own folders are; anything but `/` only in tests. */
  root: string;
};

export function thisPlace(): Place {
  return { platform: platform(), home: homedir(), env: process.env, uid: process.getuid?.() ?? 0, root: "/" };
}

/** Infinitary's data folder: INFINITARY_DATA when set, else this system's own place for it. */
export function dataFolder({ platform: system, home, env }: Place): string {
  if (env.INFINITARY_DATA) return env.INFINITARY_DATA;
  if (system === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "infinitary");
  if (system === "darwin") return join(home, "Library", "Application Support", "infinitary");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "infinitary");
}
