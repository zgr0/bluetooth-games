import { requireOptionalNativeModule } from 'expo';

type BtgameLog = { log(line: string): void };

const logger = requireOptionalNativeModule<BtgameLog>('BtgameLog');
let warned = false;

/** One line to logcat under the BTGAME tag, where `npm run bench` looks for it. */
export function logMetric(line: string): void {
  if (logger !== null) {
    logger.log(line);
    return;
  }
  if (!warned) {
    warned = true;
    console.warn('BtgameLog is missing from this dev build: rebuild it, or `npm run bench` sees nothing.');
  }
  console.log(line);
}
