export const TICK_HZ = 240
export const SNAPSHOT_HZ = TICK_HZ
export const PEER_SNAPSHOT_HZ = 60
export const ROOM_ICE = {
  stun: 'stun:stun.cloudflare.com:3478',
  // IPv6 address of stun.cloudflare.com for resolvers that only return A records.
  stunIPv6: 'stun:[2606:4700:49::]:3478',
  ipv6AfterMs: 250, ipv4AfterMs: 450, mappedIPv4AfterMs: 900,
  retryIPv6AfterMs: 5_000, connectTimeoutMs: 13_000,
}
export const SUDDEN_DEATH_OUTSIDE_TIME = .5
export const DEFAULT_ROOM = { arena: 'meridian', grouped: false, bots: 0, difficulty: 2 }
export const DEFAULT_SOLO = { arena: 'meridian', bots: 3, difficulty: 2 }
const DEFAULT_MINIMUM_KMH = 25
export const PHYSICS = {
  gravity: 18, acceleration: 15.5, braking: 31, drag: 2.7, linearDrag: .042, airDrag: .003812,
  corneringDrag: .0026, highSpeedSteerStart: 27, highSpeedSteerRange: 13,
  wallRestitution: .08, wallFriction: .24, vehicleRestitution: .07, vehicleFriction: .23,
  bounceThreshold: 3.5, maxWallRebound: 2.4, wallReboundMargin: 1.1, impactYawLimit: .24,
  wallLiftThreshold: 9, wallLiftScale: .367, maxWallLift: 8.25,
  wallReboundBoost: .49, maxWallReboundBoost: 14.5,
  spawnSpeed: 16, radius: 0.58, halfHeight: 0.53, wallHeight: .88,
  wallThickness: 0.135, trailSpacing: 1.25, trailSpeed: DEFAULT_MINIMUM_KMH / 3.6, ownClearance: 3.1,
  // Sit just behind the rear tire and its illuminated tread at z = -1.303.
  trailAnchor: { y: -0.50, z: -1.31 },
  turnRate: 2.25, cellSize: 8, countdown: 4, launchProtection: 1, roundBreak: 7.5, reconnectMs: 30_000,
}
export const CAMERA = {
  fovDegrees: 90, speedReference: 150 / 3.6, mouseRadiansPerCount: .003,
  stickYawRate: Math.PI, stickPitchRate: Math.PI * .65, // radians per second at full deflection
  chaseDistance: 6, chaseYawOffset: .24, chasePitch: 0.7397, chaseFocusHeight: .54,
  chaseLead: .15, chaseLeadMin: .085,
  chaseFloor: .8, chaseMinDistance: 1.9,
  chaseMaxElevation: 85 * Math.PI / 180, chaseMaxLookUp: 30 * Math.PI / 180,
}
export const NEON_LIGHT = {
  wallEmission: 1, hdrWallEmission: 1.33, wallEdge: .16, allyOpacity: .28,
  bloomKernel: 24,
  teamEmission: 1.54, headlampEmission: 1.58,
  tailColor: '#a32a3e', brakeColor: '#ff6673', brakeEmission: 1.14,
}
export const SKILL_BALL = {
  respawnSeconds: 12, collectRadius: 1.85, jumpSpeed: 12.25, boostKmh: 45,
  types: {
    jump: { label: '原地起跳', color: '#b484ff' },
    boost: { label: '加速', color: '#ffd065' },
    flash: { label: '闪光弹', color: '#8ff4ff' },
  },
}
export const FLASH = {
  // The wheel-to-wheel length is about 2.6 m. Distances are centre to centre in 3D.
  near: 3.9, peripheral: 50, maxDistance: 200, hold: 2, fade: 1,
}
export const DEFAULT_RULES = {
  lives: 3, rounds: 3, trailTime: 5, minimumSpeed: DEFAULT_MINIMUM_KMH, friendlyFire: false, shrinking: true,
  shrinkStart: 45, shrinkDuration: 30, shrinkHold: 20, shrinkSpeed: 2,
  outsideTime: 5, respawnTime: 5, spawnProtection: 2,
}
export const DEVICE_BENCHMARK_RULES = {
  lives: 999, rounds: 1, trailTime: 600, shrinking: true, friendlyFire: false,
  // Keep all seats respawning until the final seconds of the 15-minute run.
  shrinkStart: 866, shrinkDuration: 20, shrinkHold: 2, shrinkSpeed: .22, respawnTime: .3,
} satisfies Partial<typeof DEFAULT_RULES>
export const POWERTRAIN = {
  idle: 1500, redline: 10800, fullLoadUpshift: 10350, lightLoadUpshift: 6500,
  fullLoadDownshift: 6700, coastDownshift: 3450, downshiftRpmMargin: 500,
  // Road speed in m/s at redline for each gear, including the final-drive ratio.
  redlineSpeeds: [12.65, 15.52, 18.82, 22.5, 27.1, 32.9, 40.05, 45.5],
  overdriveTorqueScale: .9133,
  // Compact low-RPM launch clutch and slower rise than fall with the drive engaged.
  clutchRpmGain: 1450, rpmRise: 8, rpmFall: 13,
  upshiftTime: .19, upshiftRpmResponse: 28, downshiftTime: .13, backfireTime: .115,
}
export type Rules = typeof DEFAULT_RULES
export const SUDDEN_COUNTDOWN_SECONDS = 5
export function suddenDeathStart(rules: Rules) { return rules.shrinkStart + rules.shrinkDuration }

export const RULE_LIMITS = {
  lives: [1, 999, 1], rounds: [1, 999, 1], trailTime: [0.5, 600, 0.5], minimumSpeed: [1, 150, 1],
  shrinkStart: [0, 86400, 0.1], shrinkDuration: [0, 86400, 0.1], shrinkHold: [0, 86400, 0.1],
  shrinkSpeed: [0.01, 100, 0.01], outsideTime: [0.1, 3600, 0.1],
  respawnTime: [0, 3600, 0.1], spawnProtection: [0, 120, 0.1],
} as const satisfies Partial<Record<keyof Rules, readonly number[]>>
export function readRules(value: unknown, base: Rules = DEFAULT_RULES): Rules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('对战规则格式无效')
  const fields = value as Record<string, unknown>
  const result = { ...base }
  for (const key of Object.keys(result) as (keyof Rules)[]) {
    if (!(key in fields)) continue
    const field = fields[key]
    if (key === 'friendlyFire' || key === 'shrinking') {
      if (typeof field !== 'boolean') throw new Error(`${key} 需要开关值`)
      result[key] = field
      continue
    }
    const [min, max, step] = RULE_LIMITS[key]
    if (typeof field !== 'number' || !Number.isFinite(field) || field < min || field > max || (step === 1 && !Number.isInteger(field))) {
      throw new Error(`${key} 的范围为 ${min}–${max}`)
    }
    result[key] = field
  }
  return result
}
export const TOUCH_RESOLUTION = { initial: .79, min: .5, max: 1.35 }
export const QUALITY = {
  low: { scale: 0.68, bloom: false, shadows: false, particles: false },
  medium: { scale: 0.88, bloom: true, shadows: false, particles: true },
  high: { scale: 1, bloom: true, shadows: true, particles: true },
}
export const COLORS = ['#32e7ff', '#ff476d', '#ffc75a', '#a081ff', '#57ffa7', '#ff9049', '#8bb9ff', '#ff83dc']
export const DEFAULT_KEYS = { left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  throttle: ['KeyW', 'ArrowUp'], brake: ['KeyS', 'ArrowDown'], view: ['KeyV'], rear: ['KeyC'], skill: ['KeyF'] }
export const DEFAULT_PAD = { left: 'a0-', right: 'a0+', throttle: 'b7', brake: 'b6', view: 'b3', rear: 'b11', skill: 'b2' }
export const DEFAULT_PAD_MENU = { confirm: 'b0', back: 'b1', pause: 'b9', up: 'b12', down: 'b13', left: 'b14', right: 'b15' }

