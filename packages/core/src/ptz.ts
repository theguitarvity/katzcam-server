// PTZ by ONVIF ContinuousMove. On the cameras seen so far a move is a fixed step,
// overlapping moves stall the camera, so one is in flight and nothing is queued.
import { soap, type OnvifTarget } from './onvif.ts';
import { sleep, type Platform } from './platform.ts';

export type Direction = 'up' | 'down' | 'left' | 'right';

export type Vector = [-1 | 0 | 1, -1 | 0 | 1];
export type Position = { x: number; y: number }; // steps from the left and bottom end stops

/** Travel in steps; differs per camera model. These are from the first one measured. */
export const RANGE: Position = { x: 62, y: 27 };
// Far more than the travel, since the motor ignores some accepted commands.
const INTO_BOTTOM = 40;
const INTO_LEFT = 90;
/** Moves sent faster than this during a reset are more likely to be ignored. */
export const RESET_PERIOD_MS = 900;

const VECTOR: Record<Direction, Vector> = { up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0] };
const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

/**
 * Commands that head for `home` from anywhere: into the bottom-left stop, then
 * count. There is no position feedback, so the result is only approximate: two
 * runs on this camera ended a few steps apart.
 */
export function resetPlan(home: Position): Vector[] {
  const x = clamp(home.x, RANGE.x);
  const y = clamp(home.y, RANGE.y);
  const repeat = (count: number, vector: Vector) => Array.from({ length: count }, () => vector);
  const both = Math.min(x, y);
  return [
    ...repeat(INTO_BOTTOM, [-1, -1]),
    ...repeat(INTO_LEFT - INTO_BOTTOM, [-1, 0]),
    ...repeat(both, [1, 1]),
    ...repeat(x - both, [1, 0]),
    ...repeat(y - both, [0, 1]),
  ];
}

export class Ptz {
  /** Unknown until a reset; moves made by other apps are not seen. */
  position: Position | null = null;
  private direction: Direction | null = null;
  private queued: Direction | null = null;
  private left = 0;
  private busy = false;
  private plan = 0; // changes whenever a running reset must give up

  private move: (vector: Vector) => Promise<void>;
  private log: (line: string) => void;
  private resetPeriodMs: number;

  constructor(move: (vector: Vector) => Promise<void>, log: (line: string) => void = () => {}, resetPeriodMs = RESET_PERIOD_MS) {
    this.move = move;
    this.log = log;
    this.resetPeriodMs = resetPeriodMs;
  }

  /** Holds a direction (null releases); each new one moves at least `steps` times. */
  set(direction: Direction | null, steps = 1): void {
    if (direction) this.plan++; // touching the controls cancels a reset
    if (direction && direction !== this.direction) {
      this.queued = direction;
      this.left = Math.min(Math.max(1, steps), 20);
    }
    this.direction = direction;
    this.run();
  }

  /** Drops the remaining steps and any reset; the move in flight still finishes. */
  halt(): void {
    this.plan++;
    this.direction = this.queued = null;
    this.left = 0;
  }

  /** Heads for `home` via the end stops (approximate). Takes about two minutes. */
  async reset(home: Position, progress: (done: number, total: number) => void = () => {}): Promise<boolean> {
    this.halt();
    const mine = this.plan;
    while (this.busy) await sleep(50);
    if (mine !== this.plan) return false;
    this.busy = true;
    this.position = null;
    const plan = resetPlan(home);
    let failures = 0;
    try {
      for (let i = 0; i < plan.length; ) {
        if (mine !== this.plan) return false;
        try {
          const started = Date.now();
          await this.move(plan[i]);
          failures = 0;
          progress(++i, plan.length);
          const rest = this.resetPeriodMs - (Date.now() - started);
          if (rest > 0) await sleep(rest);
        } catch (error) {
          if (++failures >= 3) {
            this.log(`reset failed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
          }
          await sleep(500);
        }
      }
      this.position = { x: clamp(home.x, RANGE.x), y: clamp(home.y, RANGE.y) };
      return true;
    } finally {
      this.busy = false;
      this.run(); // a direction pressed during the reset
    }
  }

  private async run(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (;;) {
      const next = this.left > 0 ? this.queued : this.direction;
      if (!next) break;
      this.left--;
      const started = Date.now();
      try {
        await this.move(VECTOR[next]);
        const [x, y] = VECTOR[next];
        if (this.position) this.position = { x: clamp(this.position.x + x, RANGE.x), y: clamp(this.position.y + y, RANGE.y) };
        this.log(`ptz ${next}: ${Date.now() - started} ms`);
      } catch (error) {
        this.log(`ptz ${next} failed: ${error instanceof Error ? error.message : String(error)}`);
        await sleep(500);
      }
    }
    this.busy = false;
  }
}

/** A single move; no password was needed on the tested camera. */
export function onvifMove(platform: Platform, target: OnvifTarget, profile: string) {
  return async ([x, y]: Vector): Promise<void> => {
    const { status } = await soap(
      platform,
      target,
      'ptz_service',
      `<tptz:ContinuousMove><tptz:ProfileToken>${profile}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="${x}" y="${y}"/></tptz:Velocity></tptz:ContinuousMove>`,
    );
    if (status !== 200) throw new Error(`ContinuousMove: HTTP ${status}`);
  };
}
