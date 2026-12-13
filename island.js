// Mapa da ilha no servidor: mesmos obstáculos do cliente (mesma semente e mesma ordem de sorteio).
// Serve para o servidor saber onde os bots podem andar e onde as balas são bloqueadas.
function cityRng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function buildIslandObstacles() {
  const rnd = cityRng(7741);
  const OBI = [];
  const addHouse = (x, z, w, d) => {
    const hh = 5 + rnd() * 2;
    rnd(); rnd(); // cor e telhado (sorteio igual ao cliente)
    OBI.push({ x, z, hw: w / 2, hd: d / 2, h: hh });
  };
  // casas nas quadras
  for (const bx of [-90, -30, 30, 90]) for (const bz of [-90, -30, 30, 90]) {
    if (rnd() < 0.2) continue;
    const n = rnd() < 0.4 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const x = bx + (k ? (rnd() < 0.5 ? -1 : 1) * 9 : 0) + (rnd() - 0.5) * 4;
      const z = bz + (rnd() - 0.5) * 4;
      const w = 10 + rnd() * 4;
      const d = 9 + rnd() * 4;
      addHouse(x, z, w, d);
    }
  }
  // árvores
  for (let i = 0; i < 120; i++) {
    const x = (rnd() - 0.5) * 226, z = (rnd() - 0.5) * 226;
    if (Math.abs(x) < 10 || Math.abs(z) < 10 || Math.hypot(x, z) < 12) continue;
    if (OBI.some(o => Math.abs(x - o.x) < o.hw + 2.5 && Math.abs(z - o.z) < o.hd + 2.5)) continue;
    const s = 0.8 + rnd() * 0.5;
    rnd(); // cor da copa
    OBI.push({ x, z, r: 0.5 * s, h: 99 });
  }
  // caixas e pedras
  for (let i = 0; i < 60; i++) {
    const x = (rnd() - 0.5) * 220, z = (rnd() - 0.5) * 220;
    if (Math.abs(x) < 10 || Math.abs(z) < 10) continue;
    if (OBI.some(o => o.hw ? Math.abs(x - o.x) < o.hw + 2 && Math.abs(z - o.z) < o.hd + 2 : Math.hypot(o.x - x, o.z - z) < o.r + 2)) continue;
    const t = rnd();
    if (t < 0.45) { const s = 1.2 + rnd() * 0.5; OBI.push({ x, z, hw: s, hd: s, h: s * 2 }); }
    else { OBI.push({ x, z, r: 1.4, h: 2 }); }
  }
  return OBI;
}

// a fonte central e o círculo do centro também bloqueiam (igual ao cliente)
function islandWithCenter() {
  const o = buildIslandObstacles();
  o.push({ x: 0, z: 0, r: 5.5, h: 4 });
  return o;
}

module.exports = { buildIslandObstacles, islandWithCenter };
