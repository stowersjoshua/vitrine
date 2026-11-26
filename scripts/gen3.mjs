import { C, svg, write, auroraStops } from './gen.mjs';
// Palette card for docs/brand.md.
const W = 1000, H = 400;
const FONT = `font-family="Inter, 'Segoe UI', system-ui, sans-serif"`;
const rows = [
  ['Ink', [['Ink 950', C.ink950], ['Ink 900', C.ink900], ['Ink 700', '#1D2152'], ['Ink text', C.inkText]]],
  ['Aurora', [['Lagoon', C.lagoon], ['Periwinkle', C.peri], ['Orchid', C.orchid]]],
  ['Deep', [['Lagoon deep', C.lagoonDeep], ['Periwinkle deep', C.periDeep], ['Orchid deep', C.orchidDeep]]],
  ['Light', [['Frost', C.frost], ['Mist', C.mist], ['Haze', '#AEB4D8'], ['Slate', C.slate]]],
];
let body = `<title>Vitrine palette</title>
<defs><linearGradient id="aur" x1="0" y1="0" x2="1" y2="0">${auroraStops()}</linearGradient></defs>
<rect width="${W}" height="${H}" rx="20" fill="${C.ink900}"/>
<rect x="24" y="24" width="${W - 48}" height="40" rx="12" fill="url(#aur)"/>
<text x="40" y="50" ${FONT} font-size="15" font-weight="700" fill="${C.ink900}">Aurora  ·  lagoon → periwinkle → orchid</text>`;
rows.forEach(([label, sw], r) => {
  const y = 88 + r * 76;
  body += `<text x="24" y="${y + 33}" ${FONT} font-size="13" font-weight="700" fill="#AEB4D8" letter-spacing=".5">${label.toUpperCase()}</text>`;
  sw.forEach(([name, hex], i) => {
    const x = 112 + i * 218;
    body += `<rect x="${x}" y="${y}" width="56" height="56" rx="12" fill="${hex}" stroke="#fff" stroke-opacity=".14"/>`;
    body += `<text x="${x + 70}" y="${y + 24}" ${FONT} font-size="15" font-weight="600" fill="${C.frost}">${name}</text>`;
    body += `<text x="${x + 70}" y="${y + 44}" ${FONT} font-size="13" fill="#AEB4D8">${hex}</text>`;
  });
});
write('palette.svg', svg(W, H, body));
