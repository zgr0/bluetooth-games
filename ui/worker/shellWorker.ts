import { runPongLoop } from '../demo/pongHost';
import { realTimer } from '../demo/realTimer';
import { ShellHost } from '../shell/shellHost';
import type { ShellCommand, ShellPorts } from '../shell/shellTypes';
import { createWorld } from '../shell/world';

/**
 * Runs on the worker. Modules are loaded once per runtime, so this `host` is
 * the worker's own; the JS thread's copy stays empty.
 */
let stop: (() => void) | null = null;
let host: ShellHost | null = null;

/** Start the shell, ending the one before it. */
export function startShellMatch(seed: number, ports: Omit<ShellPorts, 'now'>): void {
  stopShell();
  host = new ShellHost(createWorld(seed), { ...ports, now: () => performance.now() });
  stop = runPongLoop(host, realTimer);
}

export function sendCommand(c: ShellCommand): void {
  host?.send(c);
}

export function stopShell(): void {
  stop?.();
  host?.dispose();
  stop = null;
  host = null;
}
