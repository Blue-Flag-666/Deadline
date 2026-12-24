// One white field avoids CSS compositing differences between SDR and HDR tiles.
// Binary16 channel values for 1.0 (paper white), 0.75, 1.25 and 1.5.
const white = 0x3c00
const levels = [0x3a00, 0x3d00, 0x3e00]
const width = 768, height = 144

function stripes(pixels: Uint16Array | Uint8ClampedArray, column: number, value: number) {
  for (let y = 36; y < height - 36; y++) {
    const center = (column + .5) * width / 3 + Math.round((height / 2 - y) * .38)
    for (const offset of [-28, 0, 28]) {
      let i = (width * y + center + offset - 8) * 4
      for (let x = 0; x < 16; x++, i += 4) pixels[i] = pixels[i + 1] = pixels[i + 2] = value
    }
  }
}

export function bindHdrTest(open: HTMLButtonElement) {
  const dialog = document.createElement('dialog')
  dialog.id = 'hdr-test'
  dialog.setAttribute('aria-labelledby', 'hdr-title')
  dialog.setAttribute('aria-describedby', 'hdr-hint')
  dialog.innerHTML = `<header><h3 id="hdr-title">HDR 高光检测</h3><span></span>
    <button type="button" class="icon-button" aria-label="关闭高光检测">×</button></header>
    <div class="hdr-pattern"><canvas width="${width}" height="${height}" aria-label="白底斜纹亮度对照"></canvas>
      <div><span>灰色参照</span><span>中等高光</span><span>强高光</span></div></div>
    <p id="hdr-hint" role="status"></p>
    <button type="button" class="secondary" id="compare-white">切换到标准白</button>`
  open.after(dialog)
  const field = dialog.querySelector<HTMLElement>('.hdr-pattern')!
  const badge = dialog.querySelector('header span')!
  const hint = dialog.querySelector('p')!
  const compare = dialog.querySelector<HTMLButtonElement>('#compare-white')!
  let canvas = field.querySelector('canvas')!
  let gpu: GPUCanvasContext | undefined
  let reference = false

  // Reuse the game's device and actual presentation mode. Only draw on demand.
  async function draw() {
    const world = document.getElementById('world') as HTMLCanvasElement
    const hdr = world.dataset.dynamicRange === 'HDR'
    const backend = world.dataset.runtime?.split(' · ')[0]
    badge.textContent = backend + ' · ' + world.dataset.dynamicRange
    field.hidden = false
    compare.hidden = !hdr
    // Only replace the canvas when changing context types.
    if (hdr !== !!gpu) {
      reference = false
      gpu?.unconfigure()
      gpu = undefined
      const replacement = canvas.cloneNode(false) as HTMLCanvasElement
      canvas.replaceWith(replacement)
      canvas = replacement
    }
    if (!hdr) {
      const ctx = canvas.getContext('2d')!
      const image = ctx.createImageData(width, height)
      image.data.fill(255)
      stripes(image.data, 0, 191)
      ctx.putImageData(image, 0, 0)
      hint.textContent = '当前为 SDR，只有左侧能看到灰色斜纹。请确认系统已开启 HDR，选择「优先 WebGPU」和 HDR「自动」后刷新页面。'
      return
    }
    compare.textContent = reference ? '恢复高光' : '切换到标准白'
    hint.textContent = reference ? '中间和右侧现在都是标准白。点击「恢复高光」，观察这两处是否出现亮纹。'
      : '中间或右侧出现比白底更亮的斜纹，说明 HDR 高光可见。若两处都是纯白，当前没有可见的高光差异。'
    const target = canvas
    try {
      const config = (world.getContext('webgpu') as unknown as GPUCanvasContext).getConfiguration()
      if (config?.format !== 'rgba16float' || config.toneMapping?.mode !== 'extended') throw Error()
      const { device } = config
      gpu ??= canvas.getContext('webgpu') as unknown as GPUCanvasContext
      device.pushErrorScope('validation')
      try {
        // COPY_DST | RENDER_ATTACHMENT. No pipeline, readback or frame loop.
        if (gpu.getConfiguration()?.device !== device) gpu.configure({ ...config, usage: 0x02 | 0x10 })
        if (gpu.getConfiguration()?.toneMapping?.mode !== 'extended') throw Error()
        const pixels = new Uint16Array(width * height * 4).fill(white)
        levels.forEach((level, i) => { if (!reference || i === 0) stripes(pixels, i, level) })
        device.queue.writeTexture({ texture: gpu.getCurrentTexture() }, pixels, { bytesPerRow: width * 8 }, [width, height, 1])
      } finally {
        const error = await device.popErrorScope()
        if (error) throw error
      }
    } catch {
      if (!dialog.open || target !== canvas) return
      field.hidden = compare.hidden = true
      hint.textContent = '浏览器无法绘制 HDR 测试图，请刷新页面后重试。'
    }
  }
  const observer = new MutationObserver(draw)
  open.onclick = () => {
    reference = false
    dialog.showModal()
    observer.observe(document.getElementById('world')!, { attributes: true, attributeFilter: ['data-dynamic-range'] })
    void draw()
  }
  compare.onclick = () => { reference = !reference; void draw() }
  dialog.querySelector('header button')!.addEventListener('click', () => dialog.close())
  dialog.onclose = () => {
    if (dialog.open) return
    observer.disconnect()
    gpu?.unconfigure()
  }
  return () => dialog.close()
}
