/**
 * Renders the animated doodle (scripts/recap-doodle.html) into the looping GIF at the top of the
 * recap e-mail (src/web/recap-doodle.gif). E-mail programs don't run CSS or SVG animation, a GIF they all show.
 *
 *   node scripts/make-recap-gif.mjs        (needs Playwright with Chromium)
 *
 * Every animation is set to a length that fits the loop exactly, so the GIF repeats without a jump.
 */
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import gifenc from 'gifenc'

const { GIFEncoder, quantize, applyPalette } = gifenc
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const WIDTH = 440 // shown at 220 px next to the headline: 2× for sharp screens
const VIEWBOX = '150 70 720 390' // mug to clock, without the empty floor on the sides
const LOOP = 6.4 // seconds
const FPS = 12.5 // 80 ms a frame (GIF delays are in 1/100 s)
const FRAMES = Math.round(LOOP * FPS)

// Animation lengths that divide the loop (originals in the comment)
const FIT = `
  .bob,.pony{animation-duration:1.6s!important}            /* 1.6 alternate = 3.2 */
  .tl,.tr{animation-duration:.32s!important}               /* .28 */
  .note,.steam{animation-duration:3.2s!important}          /* 3 */
  .clack{animation-duration:.64s!important}                /* .56 */
  .hm{animation-duration:6.4s!important}                   /* 8: one turn per loop */
  .hh{animation:none!important;transform:rotate(100deg)}   /* 96: would jump back */
  .tilt{animation-duration:3.2s!important}
  .pant{animation-duration:.4s!important}                  /* .35 */
  .wag{animation-duration:.32s!important}                  /* .3 */
  .blink{animation-duration:6.4s!important}                /* 4.5 */
  header,footer{display:none!important} main{padding:0!important;max-width:none!important}
  body{margin:0} :root{--bg:#ffffff!important}`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: WIDTH, height: 400 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' })
await page.goto(new URL('./recap-doodle.html', import.meta.url).href)
await page.addStyleTag({ content: FIT })
await page.evaluate((vb) => {
  document.getElementById('art').setAttribute('viewBox', vb)
  document.querySelector('#boil animate').setAttribute('dur', '.24s') // 3 wobbles, 80 ms each
  document.getAnimations().forEach((a) => a.pause())
  document.getElementById('art').pauseAnimations()
}, VIEWBOX)
const art = page.locator('#art')
const box = await art.boundingBox()
const height = Math.round(box.height)

const gif = GIFEncoder()
for (let i = 0; i < FRAMES; i++) {
  const t = i / FPS
  await page.evaluate((t) => {
    document.getAnimations().forEach((a) => { a.currentTime = t * 1000 })
    document.getElementById('art').setCurrentTime(t)
  }, t)
  const shot = await page.screenshot({ clip: { x: box.x, y: box.y, width: WIDTH, height } })
  const { data } = await rgba(shot)
  const palette = quantize(data, 64)
  gif.writeFrame(applyPalette(data, palette), WIDTH, height, { palette, delay: 1000 / FPS })
}
gif.finish()
await browser.close()

const out = fileURLToPath(new URL('../src/web/recap-doodle.gif', import.meta.url))
writeFileSync(out, gif.bytes())
console.log(`${out}: ${WIDTH}×${height}, ${FRAMES} frames, ${(gif.bytes().length / 1024).toFixed(0)} KB`)

/** PNG → RGBA pixels, decoded by the browser */
async function rgba(png) {
  const p = await browser.newPage()
  const out = await p.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = new OffscreenCanvas(img.width, img.height)
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return Array.from(ctx.getImageData(0, 0, img.width, img.height).data)
  }, png.toString('base64'))
  await p.close()
  return { data: Uint8ClampedArray.from(out) }
}
