import '@babylonjs/core/Engines/Extensions/engine.rawTexture'
import { RawCubeTexture } from '@babylonjs/core/Materials/Textures/rawCubeTexture'
import { SphericalPolynomial } from '@babylonjs/core/Maths/sphericalPolynomial'
import type { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import type { AssetContainer } from '@babylonjs/core/assetContainer'
import type { Scene } from '@babylonjs/core/scene'

// A stationary light rig for the clear coat and smoked glass. All racers share
// one small mipmapped probe, so no additional scene renders are needed.
export function lightBikeFinishes(scene: Scene, models: (AssetContainer | undefined)[]) {
  const finishes = models.flatMap(model => model?.materials ?? []).filter((m): m is PBRMaterial =>
    m.getClassName() === 'PBRMaterial' && ['carbon', 'visor', 'dark', 'gunmetal'].includes(m.name))
  if (!finishes.length) return
  const size = 128
  const faces = Array.from({ length: 6 }, (_, face) => {
    const pixels = new Uint8ClampedArray(size * size * 4)
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const u = (i + .5) * 2 / size - 1, v = (j + .5) * 2 / size - 1
      const length = Math.sqrt(1 + u * u + v * v)
      const y = (face === 2 ? 1 : face === 3 ? -1 : -v) / length
      const x = (face === 0 ? 1 : face === 1 ? -1 : face === 5 ? -u : u) / length
      const sky = 9 + 46 * Math.max(y, 0)
      const rail = 150 * Math.exp(-(((y - .06) / .045) ** 2))
      const box = 210 * Math.exp(-(((y + .26 * x - .62) / .14) ** 2)) * (.28 + .72 * x * x)
      const offset = 4 * (i + j * size)
      pixels[offset] = sky * .55 + rail * .38 + box * .87
      pixels[offset + 1] = sky * .78 + rail * .72 + box
      pixels[offset + 2] = sky + rail + box * 1.08
      pixels[offset + 3] = 255
    }
    return new Uint8Array(pixels.buffer)
  })
  const probe = new RawCubeTexture(scene, faces, size, undefined, undefined, true)
  probe.gammaSpace = true
  // Diffuse light already comes from the arena. Avoid a GPU readback for irradiance.
  probe.sphericalPolynomial = new SphericalPolynomial()
  for (const material of finishes) material.reflectionTexture = probe
}
