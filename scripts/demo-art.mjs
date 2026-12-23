// Draws the illustrated thumbnails for the fictional demo channels (fixtures/youtube.json) into web/img/demo/.
// Plain SVG, no people: a microphone for the audio channel, a loaf for the baking one, a grid for the
// spreadsheet one, each with short thumbnail text. Run after editing the fixture: node scripts/demo-art.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'web/img/demo');
const data = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/youtube.json'), 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const TEXT = {
  cnDemoAud01: ['5 MICS', 'BAD ROOM'], cnDemoAud02: ['THIN', 'VOICE?'], cnDemoAud03: ['WHICH', 'MIC?'], cnDemoAud04: ['$0 FIX'],
  cnDemoAud05: ['POP', 'FILTER?'], cnDemoAud06: ['HOW', 'CLOSE?'], cnDemoAud07: ['GAIN', '101'], cnDemoAud08: ['CLOSET', 'WEEK'],
  cnDemoAud09: ['USB', 'OR XLR?'], cnDemoAud10: ['PANELS?'],
  cnDemoBak01: ['JOB', 'SCHEDULE'], cnDemoBak02: ['5', 'MISTAKES'], cnDemoBak03: ['WORTH', 'IT?'], cnDemoBak04: ['DENSE?'],
  cnDemoBak05: ['BUSY', 'WEEKS'], cnDemoBak06: ['SLOW', 'SHAPING'], cnDemoBak07: ['WHICH', 'FLOUR?'], cnDemoBak08: ['SCORING'],
  cnDemoBak09: ['OVER', 'NIGHT'], cnDemoBak10: ['1ST VS', '100TH'],
  cnDemoXls01: ['PIVOTS', '8 MIN'], cnDemoXls02: ['STOP!'], cnDemoXls03: ['CLEAN', 'DATA'], cnDemoXls04: ['EXCEL', 'VS SHEETS'],
  cnDemoXls05: ['XLOOKUP'], cnDemoXls06: ['NOT', 'UGLY'], cnDemoXls07: ['FREEZE', 'PANES'], cnDemoXls08: ['NO', 'MACROS'],
  cnDemoXls09: ['POWER', 'QUERY'], cnDemoXls10: ['SHORT', 'CUTS']
};

let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const f = (n) => +n.toFixed(1);

const PALETTES = {
  audio: [['#0b1d3a', '#1f4e8c', '#5ee6f7'], ['#1a0f3a', '#5b2fd9', '#ffd166'], ['#0c2a2a', '#127a6a', '#a7f3c9'], ['#2a0d24', '#a3246b', '#ffd6e7']],
  baking: [['#3a1f0b', '#b5651d', '#ffe4b5'], ['#2b1a12', '#8c4a2f', '#ffd166'], ['#3b2412', '#d08a3c', '#fff3dc'], ['#1f1a12', '#6b5a3a', '#ffcf8a']],
  sheet: [['#0b2a1a', '#15803d', '#d9f99d'], ['#0f1f2e', '#2563eb', '#bfdbfe'], ['#102a26', '#0f766e', '#99f6e4'], ['#1a1a2e', '#4338ca', '#c7d2fe']]
};

function textBlock(lines, accent) {
  const size = lines.length > 1 ? 132 : 150;
  const width = Math.max(...lines.map((l) => l.length));
  const fit = Math.min(size, Math.floor(600 / (width * 0.6)));
  return lines.map((l, i) => {
    const y = 500 - (lines.length - 1 - i) * fit * 1.02;
    return `<text x="70" y="${f(y)}" font-family="Impact, 'Arial Black', 'Helvetica Neue', sans-serif" font-weight="900" font-size="${fit}" fill="${i === lines.length - 1 ? accent : '#ffffff'}" stroke="#000" stroke-width="10" paint-order="stroke" stroke-linejoin="round" letter-spacing="1">${l.replace(/&/g, '&amp;')}</text>`;
  }).join('');
}

function microphone(x, y, s, glow) {
  return `<g transform="translate(${x} ${y}) scale(${s})">
  <ellipse cx="0" cy="250" rx="120" ry="18" fill="#000" opacity=".35"/>
  <path d="M -95 -10 a 95 95 0 0 0 190 0" fill="none" stroke="#cfd6e6" stroke-width="16" stroke-linecap="round"/>
  <rect x="-8" y="85" width="16" height="150" fill="#9aa4ba"/><rect x="-70" y="230" width="140" height="18" rx="9" fill="#7b859c"/>
  <rect x="-62" y="-180" width="124" height="215" rx="62" fill="url(#metal)"/>
  <g stroke="#3b4458" stroke-width="5" opacity=".55">${[-140, -115, -90, -65, -40].map((yy) => `<line x1="-56" y1="${yy}" x2="56" y2="${yy}"/>`).join('')}</g>
  <rect x="-62" y="-30" width="124" height="16" fill="#2a3142"/>
  <rect x="-44" y="-170" width="22" height="150" rx="11" fill="#fff" opacity=".28"/>
  ${[1, 2, 3].map((i) => `<path d="M ${110 + i * 34} -150 q ${30 + i * 8} 80 0 160" fill="none" stroke="${glow}" stroke-width="10" stroke-linecap="round" opacity="${1 - i * 0.22}"/>`).join('')}
</g>`;
}

function loaf(x, y, s, glow) {
  return `<g transform="translate(${x} ${y}) scale(${s})">
  <ellipse cx="0" cy="120" rx="230" ry="34" fill="#000" opacity=".35"/>
  <ellipse cx="0" cy="105" rx="250" ry="30" fill="#c9a27a"/>
  <path d="M -200 100 C -210 -40 -90 -120 0 -120 C 90 -120 210 -40 200 100 Z" fill="url(#crust)"/>
  <g fill="none" stroke="#f6deb3" stroke-width="14" stroke-linecap="round" opacity=".9">
    <path d="M -120 -40 q 40 -40 80 -50"/><path d="M -60 10 q 50 -60 110 -70"/><path d="M 10 50 q 50 -50 110 -60"/></g>
  <path d="M -150 -10 C -130 -80 -60 -110 0 -112" fill="none" stroke="#fff" stroke-width="10" opacity=".25" stroke-linecap="round"/>
  <g stroke="${glow}" stroke-width="8" stroke-linecap="round" fill="none" opacity=".9">
    <path d="M 250 60 L 250 -150"/>${[0, 1, 2, 3].map((i) => `<path d="M 250 ${-130 + i * 40} q -30 -20 -34 -44 M 250 ${-130 + i * 40} q 30 -20 34 -44"/>`).join('')}</g>
</g>`;
}

function sheet(x, y, s, glow, mid) {
  const bars = [0.35, 0.6, 0.45, 0.85, 0.7];
  return `<g transform="translate(${x} ${y}) scale(${s})">
  <rect x="-230" y="-190" width="460" height="380" rx="22" fill="#f8fafc"/>
  <rect x="-230" y="-190" width="460" height="56" rx="22" fill="${mid}"/><rect x="-230" y="-150" width="460" height="16" fill="${mid}"/>
  <g stroke="#cbd5e1" stroke-width="3">${[-80, -26, 28, 82, 136].map((yy) => `<line x1="-230" y1="${yy}" x2="230" y2="${yy}"/>`).join('')}
  ${[-130, -30, 70, 170].map((xx) => `<line x1="${xx}" y1="-134" x2="${xx}" y2="190"/>`).join('')}</g>
  <g>${bars.map((b, i) => `<rect x="${-190 + i * 78}" y="${f(170 - b * 260)}" width="50" height="${f(b * 260)}" rx="8" fill="${i === 3 ? glow : mid}" opacity="${i === 3 ? 1 : .85}"/>`).join('')}</g>
  <circle cx="200" cy="-200" r="46" fill="${glow}"/><path d="M 182 -200 l 13 14 l 24 -28" fill="none" stroke="#0b1d12" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
</g>`;
}

function thumb(videoId, theme, i) {
  seed = [...videoId].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 2147483646 + 1;
  const [deep, mid, accent] = PALETTES[theme][i % 4];
  const sparkles = Array.from({ length: 14 }, () => `<circle cx="${f(rnd() * 1280)}" cy="${f(rnd() * 720)}" r="${f(1 + rnd() * 3)}" fill="#fff" opacity="${f(.15 + rnd() * .35)}"/>`).join('');
  const art = theme === 'audio' ? microphone(930, 330, 1.25, accent) : theme === 'baking' ? loaf(900, 420, 1.15, accent) : sheet(930, 370, 1.05, accent, mid);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
<defs>
<radialGradient id="bg" cx="72%" cy="40%" r="85%"><stop offset="0" stop-color="${mid}"/><stop offset=".55" stop-color="${deep}"/><stop offset="1" stop-color="#05070d"/></radialGradient>
<linearGradient id="metal" x1="0" x2="1"><stop offset="0" stop-color="#5b6478"/><stop offset=".45" stop-color="#e6ebf5"/><stop offset="1" stop-color="#4a5266"/></linearGradient>
<linearGradient id="crust" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e0a35c"/><stop offset=".6" stop-color="#b8692b"/><stop offset="1" stop-color="#7a3f17"/></linearGradient>
<radialGradient id="halo" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${accent}" stop-opacity=".45"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="1280" height="720" fill="url(#bg)"/>${sparkles}
<circle cx="930" cy="340" r="330" fill="url(#halo)"/>
${art}
${textBlock(TEXT[videoId] || ['DEMO'], accent)}
</svg>
`;
}

function avatar(channel, theme) {
  const [deep, mid, accent] = PALETTES[theme][0];
  const glyph = theme === 'audio' ? microphone(0, -10, .32, accent) : theme === 'baking' ? loaf(-10, 10, .3, accent) : sheet(0, 0, .3, accent, mid);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-120 -120 240 240" width="240" height="240">
<defs><radialGradient id="bg" cx="50%" cy="35%" r="75%"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${deep}"/></radialGradient>
<linearGradient id="metal" x1="0" x2="1"><stop offset="0" stop-color="#5b6478"/><stop offset=".45" stop-color="#e6ebf5"/><stop offset="1" stop-color="#4a5266"/></linearGradient>
<linearGradient id="crust" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e0a35c"/><stop offset=".6" stop-color="#b8692b"/><stop offset="1" stop-color="#7a3f17"/></linearGradient></defs>
<rect x="-120" y="-120" width="240" height="240" fill="url(#bg)"/>${glyph}</svg>
`;
}

const THEMES = { UCcnDemoQuietRoomAudio01: 'audio', UCcnDemoCrumbAndCrust001: 'baking', UCcnDemoCellByCell000001: 'sheet' };
let n = 0;
for (const c of data.channels) {
  const theme = THEMES[c.channelId] || 'audio';
  fs.writeFileSync(path.join(outDir, `${c.channelId}.svg`), avatar(c, theme));
  c.videos.forEach((v, i) => { fs.writeFileSync(path.join(outDir, `${v.videoId}.svg`), thumb(v.videoId, theme, i)); n++; });
}
console.log(`wrote ${n} thumbnails and ${data.channels.length} channel avatars to web/img/demo/`);
