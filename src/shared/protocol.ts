import type { Rules, SKILL_BALL } from '../config/defaults.ts'
import type { Point } from './maps.ts'
import type { Powertrain } from './powertrain.ts'
import type { Victory } from './soundtrack.ts'
export type Input = { steer: number; throttle: number; brake: number; auto: boolean; seq: number; ability?: string }
export const NEUTRAL: Input = { steer: 0, throttle: 0, brake: 0, auto: false, seq: 0 }
export type Driver = { id: string; name: string; team: number; color?: number; bot?: number }
export type Skill = keyof typeof SKILL_BALL.types
export type SkillBall = { id: string; skill: Skill }
export type FlashEvent = { tick: number; owner: string; position: Point; distances: Record<string, number> }
type SkillState = { held?: Skill; usedSeq?: number; lastUse?: { seq: number; kind: Skill } }
export type Rider = Driver & Point & { yaw: number; vx: number; vz: number; vy: number; speed: number;
  grounded: boolean; lives: number; alive: boolean; out: number; protectedUntil: number;
  respawnAt: number; ack: number; kills: number; powertrain?: Powertrain; skill?: SkillState }
export type TrailPoint = Point & { up?: Point; right?: Point }
export type Trail = { id: number; owner: string; team: number; color?: number; a: TrailPoint; b: TrailPoint; until: number }
export type Elimination = { id: number; tick: number; victim: string; killer?: string;
  reason: 'trail' | 'outside' | 'stall' | 'disconnect'; team: number; color?: number; position: Point; airborne?: boolean }
export type Frame = { tick: number; time: number; round: number; phase: 'countdown' | 'playing' | 'break' | 'finished';
  phaseLeft: number; ring: number; ringStage: number; suddenDeath?: true; riders: Rider[]; scores: Record<number, number>;
  winner: number | null; mvp?: string; victory?: Victory;
  events: Elimination[]; trails: Trail[]; removedThrough: number; full: boolean;
  removedOwners?: Record<string, number>; trailCursor?: number; activeTrails?: number; skillBalls?: SkillBall[]; flashes?: FlashEvent[] }
export type StartData = { arena: string; rules: Rules; drivers: Driver[] }
export type Lobby = { code: string; host: string; arena: string; rules: Rules; grouped: boolean; players: (Driver & { offline?: boolean })[];
  active: boolean; canRename?: boolean; bots: number; difficulty: number }

