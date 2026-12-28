import type { CheatReason, GameResult, PlayerIndex, QaEntry, SecretRules } from '../gameModule';
import { sha256 } from '../sha256';
import { MAX_ANSWER } from '../sim/privateGame';
import { putU32 } from './bytes';
import { NONCE_BYTES } from './messages';

/**
 * How long the friend may take to reveal, 20 s. It only counts once the friend
 * has ACKed our last move and our reveal: from then on its own reveal is on its
 * way, and a reliable message arrives within 16 s or ends the session. So whoever
 * runs into this has a working link and an app that will not say. A shorter time,
 * or one from the last move on, accuses honest players on a bad link.
 */
export const REVEAL_TIMEOUT_TICKS = 1200;

/** commit: not both digests are here. play: they are. reveal: the round is decided and has to be checked. */
export type SecretStage = 'commit' | 'play' | 'reveal';

type Committed = { readonly bytes: Uint8Array; readonly nonce: Uint8Array; readonly digest: Uint8Array };
type Revealed = { readonly bytes: Uint8Array; readonly nonce: Uint8Array };

/** SHA-256(secret bytes ‖ nonce). The nonce has a fixed length, so nothing can move from one to the other. */
export function commitmentOf(secret: Uint8Array, nonce: Uint8Array): Uint8Array {
  const b = new Uint8Array(secret.length + nonce.length);
  b.set(secret);
  b.set(nonce, secret.length);
  return sha256(b);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** What `player`'s reveal proves against them; null if everything fits. */
export function checkReveal<P>(
  rules: SecretRules<P>,
  player: PlayerIndex,
  digest: Uint8Array,
  revealed: Revealed,
  log: readonly QaEntry[]
): CheatReason | null {
  if (!equal(commitmentOf(revealed.bytes, revealed.nonce), digest)) return 'commitment';
  const secret = rules.decode(revealed.bytes);
  if (secret === null || !rules.isLegal(secret)) return 'illegal';
  const theirs = questionsTo(player, log);
  for (let i = 0; i < theirs.length; i++) {
    const e = theirs[i]!;
    if (answerOf(rules, secret, e.question, theirs.slice(0, i)) !== e.answer) return 'answer';
  }
  return null;
}

/** As it fits an input code. Cut in one place, so that the check compares what was sent. */
function answerOf<P>(rules: SecretRules<P>, secret: Readonly<P>, question: number, prior: readonly QaEntry[]): number {
  return rules.answer(secret, question, prior) & MAX_ANSWER;
}

function questionsTo(player: PlayerIndex, log: readonly QaEntry[]): readonly QaEntry[] {
  return log.filter((e) => e.asker !== player);
}

/**
 * The secrets of ONE round: ours, the friend's digest, and at the end the
 * verdict. It sends nothing itself; MatchController does.
 *
 * Everything about a commitment is in this object, and it dies with the round or
 * the session. So there is no half-committed state that a reconnect could find.
 */
export class SecretRound<P> {
  private own: Committed | null = null;
  private ownSecret: P | null = null;
  private peerDigest: Uint8Array | null = null;
  private peerSecret: P | null = null;
  private decided = false;
  /** Ticks we have run since the friend had all it needs to reveal. */
  private waited = 0;

  constructor(
    private readonly rules: SecretRules<P>,
    private readonly me: PlayerIndex,
    private readonly entropy: () => number
  ) {}

  stage(): SecretStage {
    if (this.decided) return 'reveal';
    return this.own !== null && this.peerDigest !== null ? 'play' : 'commit';
  }

  /** Our secret, null until committed. */
  mine(): Readonly<P> | null {
    return this.ownSecret;
  }

  /** The friend's, null until revealed, and for good if it cannot be read. */
  theirs(): Readonly<P> | null {
    return this.peerSecret;
  }

  peerCommitted(): boolean {
    return this.peerDigest !== null;
  }

  /** Fix our secret and return its digest. Null if there is one already or the rules forbid this one. */
  commit(secret: Readonly<P>): Uint8Array | null {
    if (this.own !== null || !this.rules.isLegal(secret)) return null;
    const scratch = new Uint8Array(this.rules.maxBytes);
    const length = this.rules.encode(secret, scratch);
    if (length < 1 || length > scratch.length) return null;
    const bytes = scratch.slice(0, length);
    // Play with what the friend will decode, not with an object the caller can still change.
    const copy = this.rules.decode(bytes);
    if (copy === null || !this.rules.isLegal(copy)) return null;
    const nonce = new Uint8Array(NONCE_BYTES);
    for (let i = 0; i < NONCE_BYTES; i += 4) putU32(nonce, i, this.entropy());
    this.own = { bytes, nonce, digest: commitmentOf(bytes, nonce) };
    this.ownSecret = copy;
    return this.own.digest;
  }

  /** False if it is refused: a second one, or a copy of ours, which would let the friend copy our reveal too. */
  onCommitment(digest: Uint8Array): boolean {
    if (this.peerDigest !== null || (this.own !== null && equal(this.own.digest, digest))) return false;
    this.peerDigest = digest.slice();
    return true;
  }

  /** The true answer to the friend's question. */
  answer(question: number, log: readonly QaEntry[]): number {
    return answerOf(this.rules, this.ownSecret!, question, questionsTo(this.me, log));
  }

  /**
   * The round is decided. The only way for our secret to get out of this object
   * in bytes, so call it for a COMMITTED terminal state, never for a predicted one.
   */
  reveal(): Revealed {
    this.decided = true;
    return this.own!;
  }

  /**
   * Once per tick: whether the friend has had its time to reveal. `heard`: it has
   * ACKed all we sent. Counts calls and not tick numbers, which jump when our own
   * phone was asleep and has not read what came in the meantime.
   */
  overdue(heard: boolean): boolean {
    if (this.decided && heard) this.waited++;
    return this.waited >= REVEAL_TIMEOUT_TICKS;
  }

  /**
   * How the round ends, given the friend's reveal. Ours is checked as well: if a
   * bug in the game made our answers wrong, the friend sees a cheat, and so must we.
   */
  verdict(revealed: Revealed, log: readonly QaEntry[], result: GameResult): GameResult {
    this.peerSecret = this.rules.decode(revealed.bytes);
    const peer: PlayerIndex = this.me === 0 ? 1 : 0;
    const theirs = checkReveal(this.rules, peer, this.peerDigest!, revealed, log);
    const ours = checkReveal(this.rules, this.me, this.own!.digest, this.own!, log);
    if (theirs === null && ours === null) return result;
    if (theirs === null) return { kind: 'cheated', player: this.me, reason: ours! };
    if (ours === null) return { kind: 'cheated', player: peer, reason: theirs };
    // One reason has to do for both phones: the host's.
    return { kind: 'cheated', player: 'both', reason: this.me === 0 ? ours : theirs };
  }
}
