import { PHYSICS } from '../config/defaults.ts'
import meridian from './arenas/meridian.json' with { type: 'json' }
import relay from './arenas/relay.json' with { type: 'json' }
import bowl from './arenas/bowl.json' with { type: 'json' }

export type Point = { x: number; y: number; z: number }
export type Spawn = { x: number; z: number; yaw: number }
type Barrier = { x: number; z: number; w: number; d: number; h: number }
export type Ramp = { x: number; z: number; w: number; d: number; h: number; direction: 1 | -1 }
export type PickupSpawn = { id: string; position: Point; pool: string }
export type Arena = {
  version: 1; id: string; name: string; description: string; half: number; ring: number;
  target: number; center: { x: number; z: number }; spawns: Spawn[]; obstacles: Barrier[]; ramps: Ramp[];
  visual: string
  bowlDepth?: number
  bowlFlat?: number
  pickupSpawns?: PickupSpawn[]
}
export function validateArena(value: unknown): Arena {
  if (!value || typeof value !== 'object') throw new Error('竞技场数据格式无效')
  const arena = value as Arena
  const key = (text: unknown) => typeof text === 'string' && text.trim().length > 0
  if (arena.version !== 1 || ![arena.id, arena.name, arena.description, arena.visual].every(key)
      || !arena.center || ![arena.half, arena.ring, arena.target, arena.center.x, arena.center.z].every(Number.isFinite)
      || arena.half <= 0 || arena.ring <= arena.target || arena.target <= 0
      || Math.max(Math.abs(arena.center.x), Math.abs(arena.center.z)) >= arena.half
      || !Array.isArray(arena.spawns) || arena.spawns.length < 8 || !Array.isArray(arena.obstacles) || !Array.isArray(arena.ramps)) {
    throw new Error('竞技场边界、缩圈或出生点配置无效')
  }
  const features = [...arena.obstacles, ...arena.ramps]
  const flat = arena.bowlFlat ?? 0
  if (arena.bowlFlat !== undefined && (!arena.bowlDepth || !Number.isFinite(flat) || flat < 0)) throw new Error('中央平地半径无效')
  if (arena.bowlDepth !== undefined && (!Number.isFinite(arena.bowlDepth) || arena.bowlDepth <= 0 || arena.bowlDepth >= arena.half - flat
      || arena.center.x !== 0 || arena.center.z !== 0 || arena.ring !== arena.half || features.length)) {
    throw new Error('曲面深度、圆心或边界配置无效')
  }
  for (const feature of features) {
    if (!feature || ![feature.x, feature.z, feature.w, feature.d, feature.h].every(Number.isFinite)
        || Math.min(feature.w, feature.d, feature.h) <= 0
        || Math.abs(feature.x) + feature.w / 2 >= arena.half || Math.abs(feature.z) + feature.d / 2 >= arena.half) {
      throw new Error('场地碰撞体越界或尺寸无效')
    }
  }
  if (arena.ramps.some(ramp => ramp.direction !== 1 && ramp.direction !== -1)) throw new Error('坡道方向无效')
  if (arena.spawns.some(spawn => !spawn || ![spawn.x, spawn.z, spawn.yaw].every(Number.isFinite)
      || Math.max(Math.abs(spawn.x), Math.abs(spawn.z)) > arena.half - 5
      || Math.hypot(spawn.x - arena.center.x, spawn.z - arena.center.z) + PHYSICS.radius > arena.ring
      || features.some(o => Math.abs(o.x - spawn.x) < o.w / 2 + 3 && Math.abs(o.z - spawn.z) < o.d / 2 + 3))) {
    throw new Error('出生位无效或被障碍覆盖')
  }
  for (const [index, spawn] of arena.spawns.entries()) {
    if (arena.spawns.slice(0, index).some(other => Math.hypot(spawn.x - other.x, spawn.z - other.z) < PHYSICS.radius * 2)) {
      throw new Error('车手出生位互相重叠')
    }
  }
  if (arena.pickupSpawns !== undefined && !Array.isArray(arena.pickupSpawns)) throw new Error('拾取物出生配置格式无效')
  const pickupIds = new Set<string>()
  for (const pickup of arena.pickupSpawns ?? []) {
    if (!pickup || !key(pickup.id) || !key(pickup.pool) || pickupIds.has(pickup.id) || !pickup.position
        || ![pickup.position.x, pickup.position.y, pickup.position.z].every(Number.isFinite)
        || pickup.position.y < 0 || Math.max(Math.abs(pickup.position.x), Math.abs(pickup.position.z)) >= arena.half) {
      throw new Error('拾取物出生位置或标识无效')
    }
    pickupIds.add(pickup.id)
  }
  return arena
}
export const ARENAS = [meridian, relay, bowl].map(validateArena)
export function arenaById(id: string): Arena {
  const arena = ARENAS.find(item => item.id === id)
  if (!arena) throw new Error('找不到竞技场')
  return arena
}
// Circular cross-section tangent to the flat infield. Its endpoint is
// (half, depth), with depth < run so the lip retains a finite tangent.
export function bowlArcRadius(arena: Arena) {
  const run = arena.half - (arena.bowlFlat ?? 0)
  const rise = arena.bowlDepth!
  return (run * run + rise * rise) / (2 * rise)
}
export function bowlHeight(arena: Arena, radius: number) {
  const run = radius - (arena.bowlFlat ?? 0)
  if (!arena.bowlDepth || run <= 0) return 0
  if (radius >= arena.half) return arena.bowlDepth
  const arc = bowlArcRadius(arena)
  return run * run / (arc + Math.sqrt(arc * arc - run * run))
}
export function bowlSlope(arena: Arena, x: number, z: number, dx: number, dz: number) {
  const radius = Math.hypot(x, z)
  const run = Math.min(radius, arena.half) - (arena.bowlFlat ?? 0)
  if (!arena.bowlDepth || run <= 0) return 0
  const arc = bowlArcRadius(arena)
  return run * (x * dx + z * dz) / (radius * Math.sqrt(arc * arc - run * run))
}
// Clip a sightline against the footprint of each solid, then compare the
// heights at entry and exit. Ramp height is linear along the segment.
export function blockedByTerrain(arena: Arena, from: Point, to: Point) {
  const dx = to.x - from.x, dz = to.z - from.z, dy = to.y - from.y
  function blocks(o: Barrier, slope = 0) {
    const x = o.x - from.x, z = o.z - from.z
    if ((!dx && Math.abs(x) > o.w / 2) || (!dz && Math.abs(z) > o.d / 2)) return false
    const u = dx ? x / dx : .5, v = dz ? z / dz : .5
    const w = dx ? o.w / (2 * Math.abs(dx)) : .5, d = dz ? o.d / (2 * Math.abs(dz)) : .5
    const enter = Math.max(0, u - w, v - d), exit = Math.min(1, u + w, v + d)
    if (enter > exit) return false
    const above = from.y - (slope ? o.h / 2 - z * slope : o.h)
    const rise = dy - dz * slope
    return above + rise * (rise < 0 ? exit : enter) <= 0
  }
  for (const o of arena.obstacles) if (blocks(o)) return true
  for (const r of arena.ramps) if (blocks(r, r.direction * r.h / r.d)) return true
  return false
}

export function rampSurface(arena: Arena, x: number, z: number) {
  if (arena.bowlDepth) {
    const radius = Math.hypot(x, z)
    return { y: radius <= arena.half ? bowlHeight(arena, radius) : -Infinity, gradient: 0, ramp: undefined }
  }
  for (const ramp of arena.ramps) {
    const progress = (z - ramp.z) * ramp.direction / ramp.d + .5
    if (Math.abs(x - ramp.x) <= ramp.w / 2 && progress >= 0 && progress <= 1) {
      return { y: progress * ramp.h, gradient: ramp.h / ramp.d * ramp.direction, ramp }
    }
  }
  return { y: 0, gradient: 0, ramp: undefined }
}
