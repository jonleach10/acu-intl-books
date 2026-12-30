// sandbox:shots's flags: sandbox:run's, and --scene to run one scene. The entry point, index.ts, calls these.

import { parseArgs } from "node:util";
import { parseSandboxArgs, type SandboxArgs } from "../cli";
import type { Scene } from "./scenes";

export interface ShotsArgs extends SandboxArgs {
  /** One scene's name, or null for all of them. */
  scene: string | null;
}

/** `[--seed <n>] [--out <dir>] [--scene <name>]`, the first two as sandbox:run takes them. */
export function parseShotsArgs(argv: readonly string[], root: string, cwd: string): ShotsArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: { seed: { type: "string" }, out: { type: "string" }, scene: { type: "string" } },
  });
  const passOn = [
    ...(values.seed === undefined ? [] : ["--seed", values.seed]),
    ...(values.out === undefined ? [] : ["--out", values.out]),
  ];
  return { ...parseSandboxArgs(passOn, root, cwd), scene: values.scene ?? null };
}

/** Every scene, or only the one named. */
export function pickScenes(scenes: readonly Scene[], name: string | null): Scene[] {
  if (name === null) return [...scenes];
  const picked = scenes.filter((s) => s.name === name);
  if (picked.length === 0)
    throw new Error(`No scene "${name}". The scenes are: ${scenes.map((s) => s.name).join(", ")}.`);
  return picked;
}
