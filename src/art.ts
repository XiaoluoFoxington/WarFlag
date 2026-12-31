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
const palettes = [['#ffd080','#5a4125'],['#9ad5f3','#23415b'],['#dae0be','#3e4a38'],['#ffa499','#593e3b'],['#b9c1dc','#383f54']]
const cards = ['card','air','scout','tower','infantry','sea','land'] as const
export function emblem(kind: keyof typeof paths, id = 0): string {
  const [ink, shade] = palettes[Math.abs(Math.trunc(id)) % palettes.length] || palettes[0]
  const card = kind === 'back' || kind === 'card'
  const badge = kind === 'flag' ? [`<path d="M45 24h8v18h-8z"/>`, `<circle cx="48" cy="33" r="8"/>`, `<path d="m42 33 8-9 8 9-8 9z"/>`][id % 3] : ''
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${card ? '-30 100 160' : '0 100 100'}">
    <defs><linearGradient id="g" x2=".45" y2="1"><stop stop-color="${shade}"/><stop offset="1" stop-color="#10242e"/></linearGradient><pattern id="p" width="9" height="9" patternUnits="userSpaceOnUse"><path d="m0 0 9 9" stroke="${ink}" opacity=".08"/></pattern></defs>
    <rect y="-30" width="100" height="160" fill="url(#g)"/><rect y="-30" width="100" height="160" fill="url(#p)"/>
    <g stroke="${ink}" fill="none" opacity=".65"><rect x="4" y="${card ? -26 : 4}" width="92" height="${card ? 152 : 92}"/>${card ? '<path d="M12 50 50-5l38 55-38 55zM43-13h14M43 113h14"/><circle cx="50" cy="50" r="32" stroke-dasharray="3 3"/>' : ''}</g>
    <g fill="${ink}">${paths[kind==='card' ? cards[id%cards.length] : kind]}</g><g fill="${shade}">${badge}</g></svg>`)
}

/** Static, first-party poster; no network assets or fonts required on a LAN. */
export function tableArt() {
  return '<img class="wf-table" alt="" src="/front.svg" fetchpriority="high">'
}
