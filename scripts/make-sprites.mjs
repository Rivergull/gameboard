// Draws the demo sprites as SVG and renders them to transparent PNGs. Run: node scripts/make-sprites.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(new URL('../bridge/package.json', import.meta.url))('playwright');

const T = Math.PI * 2;
const pt = (a, r, cx = 256, cy = 256) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
const f = (n) => n.toFixed(1);
const smooth = (pts) => pts.map(([x, y], i) => { const [nx, ny] = pts[(i + 1) % pts.length]; return `${i ? 'Q' : `M${f((pts.at(-1)[0] + x) / 2)} ${f((pts.at(-1)[1] + y) / 2)}Q`}${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`; }).join('') + 'Z';
const grad = (id, a, b, c) => `<radialGradient id="${id}" cx=".36" cy=".3" r=".8"><stop offset="0" stop-color="${a}"/><stop offset=".55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></radialGradient>`;
const shine = (x, y, rx, ry, rot) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" transform="rotate(${rot} ${x} ${y})" fill="#fff" opacity=".45"/>`;

const tcell = () => {
  const ink = '#123a6b';
  let arms = '';
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * T, [x1, y1] = pt(a, 130), [x2, y2] = pt(a, 192), l = pt(a - .1, 226), r = pt(a + .1, 226);
    const d = `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}M${f(l[0])} ${f(l[1])}L${f(x2)} ${f(y2)}L${f(r[0])} ${f(r[1])}`;
    arms += `<path d="${d}" stroke="${ink}" stroke-width="21"/><path d="${d}" stroke="#5db8f5" stroke-width="10"/>`;
  }
  return `${grad('a', '#a5e0ff', '#3d9be9', '#1b5fb4')}${grad('b', '#7cc4ff', '#2768c9', '#143f8c')}
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">${arms}</g>
  <circle cx="256" cy="256" r="146" fill="url(#a)" stroke="${ink}" stroke-width="10"/>
  <circle cx="266" cy="266" r="80" fill="url(#b)" stroke="${ink}" stroke-width="7"/>
  <g fill="#bfe6ff" opacity=".8"><circle cx="172" cy="300" r="10"/><circle cx="196" cy="338" r="7"/><circle cx="350" cy="196" r="9"/><circle cx="330" cy="352" r="8"/></g>
  ${shine(200, 180, 46, 22, -38)}${shine(242, 232, 20, 11, -38)}`;
};
const macrophage = () => {
  const ink = '#7a3410', pts = [];
  const len = [226, 196, 232, 206, 222, 190, 230, 202, 216];
  for (let i = 0; i < 9; i++) { const a = (i / 9) * T + .2; pts.push(pt(a - .13, 168), pt(a - .12, len[i]), pt(a + .12, len[i]), pt(a + .13, 168), pt(a + T / 18, 128)); }
  return `${grad('a', '#ffd98a', '#f59a2c', '#cf6413')}${grad('b', '#ffb457', '#d8641a', '#9c3d0d')}
  <path d="${smooth(pts)}" fill="url(#a)" stroke="${ink}" stroke-width="10" stroke-linejoin="round"/>
  <path d="M196 226c22-40 92-44 118-6 22 34 0 60-34 58-24-2-30 14-42 32-18 24-52 12-58-22-3-22 4-44 16-62z" fill="url(#b)" stroke="${ink}" stroke-width="7"/>
  <g stroke="${ink}" stroke-width="5"><circle cx="336" cy="310" r="21" fill="#ffe3a6"/><circle cx="296" cy="350" r="13" fill="#ffe3a6"/><circle cx="352" cy="256" r="10" fill="#ffe3a6"/><circle cx="170" cy="194" r="12" fill="#ffe3a6"/></g>
  ${shine(214, 164, 40, 15, -24)}${shine(238, 232, 22, 9, -16)}`;
};
const virus = () => {
  const ink = '#6b1a12', V = Array.from({ length: 6 }, (_, i) => pt((i / 6) * T - T / 4, 146)), I = Array.from({ length: 3 }, (_, i) => pt((i / 3) * T - T / 4, 80));
  let spikes = '';
  for (let i = 0; i < 12; i++) { const a = (i / 12) * T - T / 4, [x1, y1] = pt(a, 118), [x2, y2] = pt(a, i % 2 ? 190 : 208); spikes += `<path d="M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}" stroke="${ink}" stroke-width="22"/><path d="M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}" stroke="#ef6a45" stroke-width="10"/><circle cx="${f(x2)}" cy="${f(y2)}" r="19" fill="url(#k)" stroke="${ink}" stroke-width="8"/>`; }
  const tri = (p, c) => `<path d="M${p.map((q) => q.map(f).join(' ')).join('L')}Z" fill="${c}"/>`;
  const faces = tri(I, '#ff8d5c') + tri([V[0], I[0], V[1]], '#f7744a') + tri([V[1], I[0], I[1]], '#ee5f3d') + tri([V[1], V[2], I[1]], '#c93d28') + tri([V[2], I[1], V[3]], '#b23021') + tri([V[3], I[1], I[2]], '#d94c30') + tri([V[3], V[4], I[2]], '#bf3825') + tri([V[4], I[2], V[5]], '#e25a3a') + tri([V[5], I[2], I[0]], '#fb8052') + tri([V[5], V[0], I[0]], '#ffa274');
  return `${grad('k', '#ffc0a0', '#f0623c', '#b53222')}<g stroke-linecap="round">${spikes}</g>
  <g stroke="${ink}" stroke-width="6" stroke-linejoin="round">${faces}</g><path d="M${V.map((q) => q.map(f).join(' ')).join('L')}Z" fill="none" stroke="${ink}" stroke-width="11" stroke-linejoin="round"/>${shine(206, 168, 30, 10, -30)}`;
};
const bacterium = () => {
  const ink = '#1c5a22';
  let hairs = '';
  for (let i = 0; i < 9; i++) { const x = 178 + i * 29; hairs += `<path d="M${x} 178l${i % 2 ? 5 : -5}-30M${x} 334l${i % 2 ? -5 : 5} 30"/>`; }
  const tails = [[222, 66, 150], [256, 34, 256], [290, 60, 366]].map(([y, x, e]) => `<path d="M140 ${y}C100 ${y - 34} 96 ${(y + e) / 2 + 36} 62 ${(y + e) / 2}S30 ${e - 24} ${x - 20} ${e}"/>`).join('');
  return `${grad('a', '#d3ff9e', '#63cf4b', '#28923a')}${grad('b', '#9cf07a', '#3cae46', '#1f7a33')}
  <g transform="rotate(-38 256 256) translate(26 0)" stroke-linecap="round">
  <g fill="none" stroke="${ink}" stroke-width="17">${tails}</g><g fill="none" stroke="#7bdc5c" stroke-width="7">${tails}</g>
  <g stroke="${ink}" stroke-width="8" fill="none">${hairs}</g>
  <rect x="118" y="174" width="336" height="164" rx="82" fill="url(#a)" stroke="${ink}" stroke-width="10"/>
  <path d="M286 180c-12 26-12 126 0 152" stroke="${ink}" stroke-width="5" fill="none" opacity=".5"/>
  <rect x="158" y="216" width="104" height="80" rx="40" fill="url(#b)" stroke="${ink}" stroke-width="6"/><rect x="310" y="216" width="104" height="80" rx="40" fill="url(#b)" stroke="${ink}" stroke-width="6"/>
  ${shine(224, 198, 60, 9, 0)}${shine(368, 200, 34, 8, 0)}</g>`;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
for (const [name, draw] of Object.entries({ tcell, macrophage, virus, bacterium })) {
  await page.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${draw()}</svg>`);
  await page.screenshot({ path: fileURLToPath(new URL(`../web/public/seed/seed_${name}.png`, import.meta.url)), omitBackground: true });
}
await page.setContent(`<body style="margin:0;background:#eee;display:flex">${['tcell', 'macrophage', 'virus', 'bacterium'].map((n) => `<svg width="256" height="256" viewBox="0 0 512 512">${{ tcell, macrophage, virus, bacterium }[n]().replace(/id="(\w)"/g, `id="${n}$1"`).replace(/url\(#(\w)\)/g, `url(#${n}$1)`)}</svg>`).join('')}`);
if (process.argv[2]) { await page.setViewportSize({ width: 1024, height: 256 }); await page.screenshot({ path: process.argv[2] }); }
await browser.close();
