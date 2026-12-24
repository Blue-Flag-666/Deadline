import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'

export const hdrDisplay = matchMedia('(dynamic-range: high)')
export const hdrFormat = 'rgba16float'

export function canTryHdr() {
  return hdrDisplay.matches && typeof GPUCanvasContext !== 'undefined' &&
    typeof GPUCanvasContext.prototype.getConfiguration === 'function'
}

// Babylon owns the device, attachment format and usage flags. Change only
// presentation, keeping the existing sRGB encoding for the scene and UI.
export async function configureHdr(canvas: HTMLCanvasElement, enabled: boolean) {
  const context = canvas.getContext('webgpu') as unknown as GPUCanvasContext | null
  if (!context) return false
  const config = context.getConfiguration()
  if (config?.format !== hdrFormat) return false
  const mode = enabled ? 'extended' : 'standard'
  const device = config.device
  device.pushErrorScope('validation')
  try {
    context.configure({ ...config, toneMapping: { mode } })
    // Older implementations silently ignore unknown configuration fields.
    const actual = context.getConfiguration()
    return actual?.toneMapping?.mode === mode && context.getCurrentTexture().format === hdrFormat
  } finally {
    const error = await device.popErrorScope()
    if (error) throw new Error(error.message)
  }
}

// StandardMaterial clamps emission to 1 before multiplying by vertex tint.
// For unlit neon restore the full value before fog, in the original draw.
export class HdrEmission extends MaterialPluginBase {
  constructor(material: StandardMaterial) {
    super(material, 'HdrEmission', 100, {}, true, true)
    this.doNotSerialize = true
  }
  override getClassName() { return 'HdrEmission' }
  override isCompatible(language: ShaderLanguage) { return language === ShaderLanguage.WGSL }
  override getCustomCode(stage: string) {
    return stage === 'fragment' ? { CUSTOM_FRAGMENT_BEFORE_FOG: 'color = vec4f(emissiveColor * baseColor.rgb, color.a);' } : null
  }
}
