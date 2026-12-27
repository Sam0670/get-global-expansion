// The GET logo: a globe with a gold orbit and a star (the team's mark, drawn for this site).
window.GETLogo = function (size, opts) {
  const o = opts || {};
  const id = "g" + Math.random().toString(36).slice(2, 7);
  const label = o.label === false ? "" : `<text x="32" y="38.5" text-anchor="middle" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-weight="800" font-size="15.5" letter-spacing="1" fill="#fff">GET</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" role="img" aria-label="GET">
  <defs>
    <linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8a5ad6"/><stop offset="1" stop-color="#3b1d73"/></linearGradient>
    <linearGradient id="${id}o" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f7d27a"/><stop offset="1" stop-color="#e59a2c"/></linearGradient>
    <clipPath id="${id}c"><circle cx="32" cy="32" r="25"/></clipPath>
  </defs>
  <circle cx="32" cy="32" r="25" fill="url(#${id}b)"/>
  <g clip-path="url(#${id}c)" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="1.1">
    <ellipse cx="32" cy="32" rx="10" ry="25"/><ellipse cx="32" cy="32" rx="19" ry="25"/>
    <line x1="7" y1="32" x2="57" y2="32"/><path d="M9 21 Q32 26 55 21"/><path d="M9 43 Q32 38 55 43"/>
  </g>
  <ellipse cx="32" cy="32" rx="29" ry="10.5" transform="rotate(-24 32 32)" fill="none" stroke="url(#${id}o)" stroke-width="2.4" stroke-linecap="round" pathLength="100" stroke-dasharray="88 12" stroke-dashoffset="-6"/>
  <path d="M57.45 15.31 L59.41 18.15 L62.82 17.70 L60.73 20.44 L62.21 23.55 L58.96 22.41 L56.46 24.77 L56.54 21.33 L53.52 19.68 L56.82 18.70Z" fill="#f7c95a" stroke-linejoin="round"/>
  ${label}
</svg>`;
};

// Tab icon
(function () {
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = "data:image/svg+xml," + encodeURIComponent(window.GETLogo(64));
  document.head.appendChild(link);
})();
