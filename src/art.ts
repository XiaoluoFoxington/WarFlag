/** Self-contained, original fallback artwork. Never interpolate pack text into SVG. */
const paths = {
  infantry: '<path d="M19 46a31 31 0 0 1 62 0h6v8H13v-8zM27 60h12l12 12 12-12h11L51 85z"/><path d="m46 23 9 1-1 15-9-1z" fill="#163339"/>',
  scout: '<path fill-rule="evenodd" d="M6 50q44-59 88 0-44 59-88 0zm24 0a20 20 0 1 0 40 0 20 20 0 1 0-40 0zm10 0a10 10 0 1 0 20 0 10 10 0 1 0-20 0z"/>',
  amphibious: '<path d="M13 46h76L77 62H26zM22 41l7-12h30l12 12zM56 31h34v5H56zM12 69l12-5 14 6 13-6 13 6 14-6 12 5v8l-12-5-14 6-13-6-13 6-14-6-12 5z"/>',
  land: '<path d="M12 59h76l-7 14H21zM9 52l8-10h16l6-13h21l8 13h18l6 10zM59 31h34v5H59z"/><path d="M23 65h54" stroke="#132a32" stroke-width="5" stroke-dasharray="5 6"/>',
  sea: '<path d="M7 53h86L73 69H26zM21 48V37h16l5-11h14l4 11h15v11zM47 25V12h5v13zM15 75h65l-7 5H22z"/>',
  air: '<path d="M50 7q6 3 6 16l1 15 33 21v7l-33-9-3 20 12 9v5l-16-4-16 4v-5l12-9-3-20-33 9v-7l33-21 1-15q0-13 6-16"/>',
  tower: '<path d="M17 80h66v7H17zm17-8 10-26h12l10 26H55l-5-14-5 14zM24 47l27-27 10 10-27 27zM49 18l7-7 5 5-7 7zM63 32l8-7 5 5-8 7zM36 53l24-24 10 10-24 24z"/>',
  bomber: '<path d="M50 8q6 6 8 25l36 27v11L65 57l-4 16-11 15-11-15-4-16L6 71V60l36-27q2-19 8-25"/>',
  transport: '<path d="M7 53h86L73 69H26zM16 46V32h13v14zm18 0V32h13v14zm18 0V32h13v14zm18 0V21h11v25zM15 75h65l-7 5H22z"/>',
  flag: '<path d="M16 18 25 12v70l-9 7zm16-4h52L66 34l15 18H32zm0 45h36L49 70H32z"/>',
  card: '<path fill-rule="evenodd" d="M50 10 84 50 50 90 16 50zM50 29 31 50l19 21 19-21z"/><path d="M50 38 60 50 50 62 40 50z"/>',
  back: '<path d="m50 12 12 23 24 7-19 18 3 25-20-12-20 12 3-25-19-18 24-7z"/>',
}
const palettes = [['#81ebc5','#164841'],['#f4c588','#543927'],['#8bceff','#1f4059'],['#ffa499','#593e3b'],['#c4b1ff','#3a3154']]
export function emblem(kind: keyof typeof paths, id = 0): string {
  const [ink, shade] = palettes[Math.abs(Math.trunc(id)) % palettes.length] || palettes[0]
  const card = kind === 'back' || kind === 'card'
  const badge = kind === 'flag' ? [`<path d="M45 24h8v18h-8z"/>`, `<circle cx="48" cy="33" r="8"/>`, `<path d="m42 33 8-9 8 9-8 9z"/>`][id % 3] : ''
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${card ? '-30 100 160' : '0 100 100'}">
    <defs><linearGradient id="g" x2=".45" y2="1"><stop stop-color="${shade}"/><stop offset="1" stop-color="#10242e"/></linearGradient><pattern id="p" width="9" height="9" patternUnits="userSpaceOnUse"><path d="m0 0 9 9" stroke="${ink}" opacity=".08"/></pattern></defs>
    <rect y="-30" width="100" height="160" fill="url(#g)"/><rect y="-30" width="100" height="160" fill="url(#p)"/>
    <g stroke="${ink}" fill="none" opacity=".55"><rect x="4" y="${card ? -26 : 4}" width="92" height="${card ? 152 : 92}" rx="4"/>${card ? '<path d="M12 50 50-5l38 55-38 55zM43-13h14M43 113h14"/>' : ''}</g>
    <g fill="${ink}">${paths[kind]}</g><g fill="${shade}">${badge}</g></svg>`)
}

/** A tiny axonometric tabletop. Draw back to front for occlusion. */
export function tableArt(): string {
  const cell = (x: number, y: number) => `${320 + (x-y)*53} ${92+(x+y)*26}`
  const tile = 'M0-25 51 0 0 25-51 0Z'
  let s = `<svg class="wf-table" viewBox="0 0 640 440" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="tile" x2=".7" y2="1"><stop stop-color="#41636a"/><stop offset="1" stop-color="#253f46"/></linearGradient>
    <linearGradient id="sea" x2="0" y2="1"><stop stop-color="#174963"/><stop offset="1" stop-color="#143346"/></linearGradient>
    <linearGradient id="plate"><stop stop-color="#142c36"/><stop offset=".52" stop-color="#102630"/><stop offset="1" stop-color="#24404a"/></linearGradient>
    <radialGradient id="shadow"><stop stop-opacity=".67"/><stop offset="1" stop-opacity="0"/></radialGradient></defs>
    <ellipse cx="318" cy="268" rx="315" ry="154" fill="url(#shadow)"/>
    <g fill="none" stroke="#4c8587" opacity=".6" stroke-width=".8"><path d="m4 222 316-155 316 155-316 155zM320 44v46M10 222h32m556 0h32M320 355v43" stroke-dasharray="4 5"/><ellipse cx="320" cy="222" rx="276" ry="164" stroke-dasharray="2 9"/></g>`
  const pieces: Record<string,[keyof typeof paths,boolean]> = {'0:0':['flag',false],'0:2':['land',false],'1:1':['sea',false],'4:1':['air',false],'3:3':['land',true],'1:4':['sea',true],'3:5':['flag',true],'5:3':['air',true]}
  for (let j=0;j<6;j++) for (let i=0;i<6;i++) {
    const sea = (i===1 || i===4) && j!==2 && j!==3
    const selected = i===3 && j===3
    const target = i===3 && j===2
    s += `<g transform="translate(${cell(i,j)})"><path d="M-51 0 0 25 51 0v12L0 37-51 12Z" fill="url(#plate)" stroke="#30505a"/>
      <path d="${tile}" fill="${selected ? '#237569' : target ? '#715947' : sea ? 'url(#sea)' : 'url(#tile)'}" stroke="${selected ? '#8ff8d0' : target ? '#ffcd89' : '#56737a'}" stroke-width="${selected || target ? 2 : .8}"/>`
    if(sea) s += '<path d="m-19-3 13-4 14 5 11-3M-19 4l13-4L8 5l11-3" stroke="#4783a1" fill="none"/>'
    if(target) s += '<ellipse rx="19" ry="10" fill="none" stroke="#ffd18c" stroke-dasharray="9 4"/><ellipse rx="6" ry="3" fill="#ffd18c"/>'
    s+='</g>'
  }
  for(let j=0;j<6;j++) for(let i=0;i<6;i++) {
    const item = pieces[`${i}:${j}`]; if (!item) continue
    const [kind,ally] = item
    const ink=ally?'#92f8da':'#ffad98', face=ally?'#207969':'#994e43', base=ally?'#124c48':'#66372f'
    s+=`<g transform="translate(${cell(i,j)})"><ellipse cy="5" rx="33" ry="16" fill="#04161e" opacity=".45"/>
      <path d="M-28-10v12a28 14 0 0 0 56 0v-12" fill="${base}" stroke="${face}"/>
      <ellipse cy="-10" rx="28" ry="14" fill="${face}" stroke="${ink}" stroke-width="1.4"/><ellipse cy="-10" rx="22" ry="10" fill="none" stroke="${ink}" opacity=".45"/>`
    if(kind==='flag') s+=`<path d="M0-10v-85" stroke="${ink}" stroke-width="4"/><path d="M2-94q15-7 31 1t34 0L55-75l12 18q-17 7-34 0T2-58Z" fill="${face}" stroke="${ink}"/><path d="M13-85l26 9-26 8z" fill="${ink}"/>`
    else s += `<path d="m0-12-26-14v-34l26-12 26 12v34z" fill="${base}" stroke="${ink}" stroke-width="2"/><g transform="translate(-23,-66) scale(.46)" fill="${ink}">${paths[kind]}</g>`
    s+='</g>'
  }
  return s+`<path d="M346 202Q395 154 376 208" stroke="#f3c875" stroke-width="2.5" stroke-dasharray="6 5" fill="none"/><path d="m373 220-3-18 14 6z" fill="#f3c875"/>
    <g font-family="monospace" font-size="10" letter-spacing="2" fill="#91bbbc"><text x="28" y="186">N / 01</text><text x="547" y="270">S / 02</text></g></svg>`
}
