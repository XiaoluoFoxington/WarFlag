/** node tests/workshop-sticky.mjs — render only the workshop, without a server or dist. */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'vite'

const [bundle] = await build({
  configFile: false, logLevel: 'error',
  build: { write: false, lib: { entry: 'src/workshop.ts', formats: ['iife'], name: 'Workshop' } },
})
const browser = await chromium.launch({ channel: process.env.WARFLAG_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) })
try {
  const page = await browser.newPage({ hasTouch: true })
  page.setDefaultTimeout(4000)
  await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="app"></div></body></html>')
  await page.addStyleTag({ path: 'src/base.css' })
  await page.addStyleTag({ content: bundle.output.find(item => item.fileName.endsWith('.css')).source })
  await page.addScriptTag({ content: bundle.output.find(item => item.type === 'chunk').code })
  await page.evaluate(() => {
    const info = { name: '示例', description: '长篇说明\n'.repeat(80), hooks: [] }
    const draft = {
      ...info, author: '',
      units: [{ ...info, uid: 0, mode: 'normal', branch: 'land', movement: 'o.', attack: 'o.', targets: [], cargo: [],
        hooks: Array.from({length: 8}, () => ({ event: 'deploy', when: 'after', scope: 'unit', blocks: [] })) }],
      cards: [{ ...info, zid: 0, country: null, target: 'none' }],
      countries: [{ ...info, cid: 0, lines: Array(5).fill('land'), cards: [] }],
    }
    Workshop.mountWorkshop(document.querySelector('#app'), { draft, save: async () => {} })
  })

  const editor = page.locator('.wf-ws-editor')
  const tabs = page.locator('.wf-ws-subtabs')
  const jump = page.locator('.wf-ws-jump')
  const bottom = () => editor.evaluate(el => { el.scrollTop = el.scrollHeight })
  const checkPinned = async () => {
    const box = await tabs.boundingBox()
    const region = await editor.boundingBox()
    assert.ok(Math.abs(box.y - region.y) <= 1, `tabs at ${box.y}, expected ${region.y}`)
    assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth), 'no horizontal overflow')
    return box.y + box.height
  }
  for (const [width, height] of [[1280, 800], [390, 844], [320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height })
    for (const kind of ['战术牌', '国家', '单位']) {
      await page.locator('.wf-ws-tab').filter({ hasText: kind }).tap()
      await bottom()
      await checkPinned()
      const shift = await editor.evaluate(el => {
        const area = el.querySelector('.wf-ws-area')
        const start = el.scrollTop
        area.value += '继续编辑'
        area.dispatchEvent(new Event('input', { bubbles: true }))
        return el.scrollTop - start
      })
      assert.ok(Math.abs(shift) <= 1, `editing a long description shifted the view by ${shift}px`)
      await tabs.getByText('基础信息').tap()
      const first = page.locator('.wf-ws-section:visible .wf-ws-input').first()
      const field = await first.boundingBox()
      assert.ok(field.y >= await checkPinned() && field.y < height, 'first field visible under tabs')
      await editor.evaluate(el => { el.scrollTop += 80 })
      await first.focus()
      const bar = await tabs.boundingBox()
      assert.ok((await first.boundingBox()).y >= bar.y + bar.height, 'focused field visible')
    }
    await bottom()
    const before = await editor.evaluate(el => el.scrollTop)
    await tabs.getByText('基础信息').focus()
    assert.equal(await editor.evaluate(el => el.scrollTop), before, 'tab focus keeps position')
    // Playwright's locator.tap() may scroll the target before tapping it.
    const effects = await tabs.getByText('效果积木').boundingBox()
    await page.touchscreen.tap(effects.x + effects.width / 2, effects.y + effects.height / 2)
    await checkPinned()
    await bottom()
    const edge = await checkPinned()
    if (height > 520) {
      assert.ok(Math.abs((await jump.boundingBox()).y - edge) <= 1, 'effect selector under tabs')
      const position = await editor.evaluate(el => el.scrollTop)
      await jump.focus()
      assert.equal(await editor.evaluate(el => el.scrollTop), position, 'effect selector focus keeps position')
    }
    await jump.selectOption('2')
    const group = await page.locator('.wf-hook[data-hook="2"]').boundingBox()
    const inset = height > 520 ? (await jump.boundingBox()).height : 0
    assert.ok(group.y >= edge + inset && group.y < height, 'jump target not obscured')
    console.log(`Workshop scrolling: ${width}×${height} passed`)
  }
} finally { await browser.close() }
