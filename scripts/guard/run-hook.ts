// One git hook's run: the guard's commands for it, each checked, and every refusal printed. All must pass.

import { type GuardPaths, type GuardPorts, main } from "./cli";
import { guardCommands, type HookName, objectCommands, SHAPES_ONLY, skipsLists } from "./hooks";
import { remoteAt } from "./remote";

/** The hook's exit code: 0 lets git go on. Throws when a check can't run, and then git must stop too. */
export async function runHook(
  hook: HookName,
  args: readonly string[],
  stdin: string,
  env: Readonly<Record<string, string | undefined>>,
  ports: GuardPorts,
  paths: GuardPaths,
  print: (text: string) => void,
): Promise<number> {
  // Said as soon as it's known: checking everything can take a while.
  const remote = remoteAt(args[1], ports.git, (line) => print(`The real-data guard: ${line}\n`));
  const commands = [
    ...(hook === "pre-push" ? objectCommands(stdin, env) : []),
    ...(await guardCommands(hook, args, stdin, env, ports.git, remote)),
  ];
  if (commands.length > 0 && skipsLists(env)) print(`The real-data guard: ${SHAPES_ONLY}\n`);
  let exitCode = 0;
  let inCommits = false;
  for (const command of commands) {
    const result = await main(command, ports, paths);
    if (result.exitCode === 0) continue;
    print(`The real-data guard (${hook}) refused:\n${result.output}`);
    exitCode = result.exitCode;
    // Only which commits are read turns on what the remote has.
    if (result.exitCode === 1 && (command[0] === "range" || command[0] === "all")) inCommits = true;
  }
  const hint = inCommits ? await remote.hint() : null;
  if (hint !== null) print(`The real-data guard: ${hint}\n`);
  return exitCode;
}
