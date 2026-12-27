import { PongHost, runPongLoop, type PongMatchConfig, type PongPorts } from '../demo/pongHost';
import { realTimer } from '../demo/realTimer';

/**
 * Runs on the worker. Modules are loaded once per runtime, so this `stop` is
 * the worker's own; the JS thread's copy stays empty.
 */
let stop: (() => void) | null = null;
let host: PongHost | null = null;

/** Start a match, ending the one before it. */
export function startMatch(cfg: PongMatchConfig, ports: Omit<PongPorts, 'now'>): void {
  stopMatch();
  // Not rounded like realTimer: this one only measures.
  host = new PongHost(cfg, { ...ports, now: () => performance.now() });
  stop = runPongLoop(host, realTimer);
}

export function rematch(): void {
  host?.rematch();
}

export function stopMatch(): void {
  stop?.();
  host?.dispose();
  stop = null;
  host = null;
}
