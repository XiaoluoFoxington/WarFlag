/** Regenerate the editable mechanics demo with self-contained original WebP artwork. */
import { chromium } from 'playwright'
import { readFile,writeFile } from 'node:fs/promises'
import { emblem } from '../src/art.ts'
const demoUrl=new URL('../warflag/demo.json',import.meta.url)
const demo=JSON.parse(await readFile(demoUrl,'utf8'))
const browser=await chromium.launch({channel:process.env.WARFLAG_CHANNEL || (process.platform==='win32'?'msedge':undefined)})
try {
  const page=await browser.newPage()
  function paint(src,caption='',index=0) {
    return page.evaluate(async ({src,caption,index})=>{
      const icon=new Image(); icon.src=src; await icon.decode()
      const canvas=document.createElement('canvas')
      canvas.width=caption?540:128; canvas.height=caption?856:128
      const ctx=canvas.getContext('2d')
      if (!caption) ctx.drawImage(icon,0,0,128,128)
      else {
        const color=['#73dfbc','#eeb377','#88c8ef','#ed9683','#b19bfc'][index%5]
        const g=ctx.createLinearGradient(0,0,220,835)
        g.addColorStop(0,color); g.addColorStop(.55,'#1b3441'); g.addColorStop(1,'#0a1d28')
        ctx.fillStyle=g; ctx.fillRect(0,0,540,856)
        ctx.fillStyle='#081f2e88'; ctx.fillRect(0,0,540,856)
        ctx.strokeStyle=color; ctx.lineWidth=2; ctx.strokeRect(22,22,496,812)
        ctx.save(); ctx.beginPath(); ctx.rect(22,22,496,812); ctx.clip()
        ctx.globalAlpha=.22
        for(let i=0;i<42;i++){
          ctx.beginPath();ctx.arc(270,387,70+13*i,0,Math.PI*2);ctx.stroke()
        }
        for(let i=0;i<18;i++) {
          ctx.beginPath();ctx.moveTo(270,387);ctx.lineTo(270+600*Math.cos(i*Math.PI/9),387+600*Math.sin(i*Math.PI/9));ctx.stroke()
        }
        ctx.restore()
        ctx.save();ctx.translate(270,387);ctx.rotate(Math.PI/4);ctx.fillStyle='#0e222c';ctx.fillRect(-169,-169,338,338);ctx.strokeRect(-169,-169,338,338);ctx.strokeRect(-158,-158,316,316);ctx.restore()
        ctx.save();ctx.beginPath();ctx.arc(270,387,136,0,Math.PI*2);ctx.clip();ctx.drawImage(icon,129,246,282,282);ctx.restore()
        ctx.fillStyle=color;ctx.font='bold 24px monospace';ctx.textAlign='center';ctx.fillText(`W A R F L A G    /    0${index+1}`,270,89)
        ctx.fillStyle='#f2f9f6';ctx.font='bold 56px Microsoft YaHei, sans-serif';ctx.fillText(caption,270,725,440)
        ctx.fillStyle=color;ctx.fillRect(235,772,70,4)
      }
      return canvas.toDataURL('image/webp',.91)
    },{src,caption,index})
  }
  const units=['infantry','land','sea','air','bomber','transport','tower','scout','amphibious']
  const cards=['card','scout','tower','infantry','sea','transport','air']
  for(const u of demo.units) u.icon=await paint(emblem(units[u.uid],u.uid))
  for(const c of demo.cards) c.art=await paint(emblem(cards[c.zid],c.zid),c.name,c.zid)
  for(const country of demo.countries) {
    const src=emblem('flag',country.cid)
    country.icon=await paint(src);country.back=await paint(src,country.name,country.cid)
  }
  await writeFile(demoUrl,JSON.stringify(demo,null,1)+'\n')
} finally {await browser.close()}
