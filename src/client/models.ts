import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader'
import type { Scene } from '@babylonjs/core/scene'
import '@babylonjs/loaders/glTF/2.0/glTFLoader'
import { registerBuiltInGLTFExtensions } from '@babylonjs/loaders/glTF/2.0/Extensions/dynamic'

// Keep support for replacement models without loading every optional glTF extension at startup.
registerBuiltInGLTFExtensions()

export function loadGlb(url: string, scene: Scene) {
  return LoadAssetContainerAsync(url, scene, { pluginExtension: '.glb' })
}
