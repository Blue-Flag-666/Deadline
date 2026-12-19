import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader'
import type { Scene } from '@babylonjs/core/scene'
import '@babylonjs/loaders/glTF/2.0/glTFLoader'
import { registerBuiltInGLTFExtensions } from '@babylonjs/loaders/glTF/2.0/Extensions/dynamic'

// Keep support for replacement models without loading every optional glTF extension at startup.
registerBuiltInGLTFExtensions()

async function download(url: string, retry = true): Promise<Uint8Array> {
  let transient = true
  try {
    const response = await fetch(url, { cache: retry ? 'default' : 'reload' })
    if (!response.ok) {
      transient = response.status === 408 || response.status >= 500
      throw new Error(`模型加载失败 ${response.status} · ${url}`)
    }
    const data = await response.arrayBuffer()
    const header = new DataView(data)
    // The embedded length is the decoded size, even for Brotli transfers.
    if (data.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(8, true) !== data.byteLength) {
      throw new Error('模型数据不完整 · ' + url)
    }
    return new Uint8Array(data)
  } catch (error) {
    if (!retry || !transient) throw error
    await new Promise(resolve => setTimeout(resolve, 300))
    return download(url, false)
  }
}

export async function loadGlb(url: string, scene: Scene) {
  const file = new URL(url, document.baseURI)
  const data = await download(file.href)
  return LoadAssetContainerAsync(data, scene, { pluginExtension: '.glb',
    rootUrl: new URL('.', file).href, name: file.pathname.split('/').pop() })
}
