// お手本の生成モジュール：「夕暮れの浮島と灯台」
// LLM へのプロンプトに見本として入れ、LLM が使えないときの代わり（mock）にも使う。
// 約束：import は書かない。必要なものはすべて ctx から受け取る。

export default function build(ctx) {
  const { THREE, addons, helpers } = ctx;
  const { RoundedBoxGeometry, mergeGeometries } = addons;
  const rand = helpers.rng(2026);
  const root = new THREE.Group();
  root.name = "Lighthouse_Isles";

  // ---------- テクスチャ（canvas に描いて作る。凹凸は normalFromHeight で法線マップに） ----------
  function stoneSet() {
    const { canvas: c, ctx: g } = helpers.canvas(256);
    const { canvas: h, ctx: hg } = helpers.canvas(256);
    g.fillStyle = "#7b6f80"; g.fillRect(0, 0, 256, 256);
    hg.fillStyle = "#808080"; hg.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 140; i++) {
      const x = rand() * 256, y = rand() * 256, r = 6 + rand() * 26, s = 90 + rand() * 60;
      g.fillStyle = `rgba(${s},${s - 12},${s + 8},0.35)`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      hg.fillStyle = `rgba(${s + 40},${s + 40},${s + 40},0.4)`;
      hg.beginPath(); hg.arc(x, y, r, 0, Math.PI * 2); hg.fill();
    }
    for (let i = 0; i < 40; i++) {
      hg.strokeStyle = "rgba(20,20,20,0.6)"; hg.lineWidth = 1 + rand() * 2;
      hg.beginPath(); hg.moveTo(rand() * 256, rand() * 256); hg.lineTo(rand() * 256, rand() * 256); hg.stroke();
    }
    return {
      map: helpers.texture(c, { repeat: [3, 2] }),
      normalMap: helpers.normalFromHeight(h, { strength: 3, repeat: [3, 2] }),
    };
  }

  function stripeSet() {
    const { canvas: c, ctx: g } = helpers.canvas(128, 256);
    const { canvas: h, ctx: hg } = helpers.canvas(128, 256);
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? "#f3ece0" : "#c8453e";
      g.fillRect(0, i * 32, 128, 32);
    }
    hg.fillStyle = "#909090"; hg.fillRect(0, 0, 128, 256);
    for (let y = 0; y < 256; y += 8) {
      hg.fillStyle = "#505050"; hg.fillRect(0, y, 128, 1); // 石積みの目地
      const off = (y / 8) % 2 ? 0 : 8;
      for (let x = off; x < 128; x += 16) hg.fillRect(x, y, 1, 8);
    }
    return {
      map: helpers.texture(c),
      normalMap: helpers.normalFromHeight(h, { strength: 2.5 }),
    };
  }

  function tileSet() {
    const { canvas: c, ctx: g } = helpers.canvas(256);
    const { canvas: h, ctx: hg } = helpers.canvas(256);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const x = col * 32 + (row % 2 ? 16 : 0), y = row * 32;
        const t = 0.85 + rand() * 0.15;
        g.fillStyle = `rgb(${Math.round(70 * t)},${Math.round(104 * t)},${Math.round(150 * t)})`;
        g.fillRect(x, y, 31, 31);
        const grad = hg.createLinearGradient(0, y, 0, y + 32);
        grad.addColorStop(0, "#5a5a5a"); grad.addColorStop(1, "#c8c8c8");
        hg.fillStyle = grad; hg.fillRect(x, y, 31, 31);
      }
    }
    return {
      map: helpers.texture(c, { repeat: [2, 2] }),
      normalMap: helpers.normalFromHeight(h, { strength: 2, repeat: [2, 2] }),
    };
  }

  function plasterSet() {
    const { canvas: c, ctx: g } = helpers.canvas(128);
    g.fillStyle = "#efe4cf"; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 600; i++) {
      g.fillStyle = rand() > 0.5 ? "rgba(255,255,255,0.25)" : "rgba(160,140,110,0.12)";
      g.fillRect(rand() * 128, rand() * 128, 1 + rand() * 2, 1 + rand() * 2);
    }
    return { map: helpers.texture(c, { repeat: [2, 1] }) };
  }

  // ---------- マテリアル ----------
  const stone = stoneSet();
  const mats = {
    rock: new THREE.MeshStandardMaterial({ name: "Rock", ...stone, roughness: 0.9 }),
    soil: new THREE.MeshStandardMaterial({ name: "Soil", color: "#8a5a44", roughness: 0.95 }),
    grass: new THREE.MeshStandardMaterial({ name: "Grass", color: "#86c27a", roughness: 0.85 }),
    tower: new THREE.MeshStandardMaterial({ name: "Lighthouse_Stripes", ...stripeSet(), roughness: 0.7 }),
    trim: new THREE.MeshStandardMaterial({ name: "Iron_Trim", color: "#2f3445", roughness: 0.45, metalness: 0.6 }),
    roofRed: new THREE.MeshStandardMaterial({ name: "Roof_Red", color: "#b7413a", roughness: 0.6 }),
    lamp: new THREE.MeshStandardMaterial({ name: "Lamp_Glow", color: "#fff1c4", emissive: "#ffc46b", emissiveIntensity: 3 }),
    plaster: new THREE.MeshStandardMaterial({ name: "Plaster", ...plasterSet(), roughness: 0.92 }),
    tiles: new THREE.MeshStandardMaterial({ name: "Roof_Tiles", ...tileSet(), roughness: 0.65 }),
    wood: new THREE.MeshStandardMaterial({ name: "Wood", color: "#6b4a35", roughness: 0.8 }),
    window: new THREE.MeshStandardMaterial({ name: "Window_Glow", color: "#ffe2a8", emissive: "#ffb054", emissiveIntensity: 2 }),
    leaf: new THREE.MeshStandardMaterial({ name: "Leaves", color: "#4f9a62", roughness: 0.8, flatShading: true }),
    leaf2: new THREE.MeshStandardMaterial({ name: "Leaves_Light", color: "#7cc47b", roughness: 0.8, flatShading: true }),
    cloud: new THREE.MeshStandardMaterial({ name: "Cloud", color: "#fff7f2", roughness: 1 }),
  };

  // ---------- 部品 ----------
  /** 浮島：上面 y=0、半径 r。草の板＋土の帯＋下に尖る岩 */
  function island(r, depth, seed) {
    const g = new THREE.Group();
    const top = new THREE.Mesh(helpers.displace(new THREE.CylinderGeometry(r, r * 0.97, 0.08 * r, 40, 2), { amount: 0.02 * r, frequency: 3 / r, seed }), mats.grass);
    top.position.y = -0.04 * r;
    const soil = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.97, r * 0.9, 0.12 * r, 40, 1), mats.soil);
    soil.position.y = -0.14 * r;
    const pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      pts.push(new THREE.Vector2(r * 0.9 * Math.pow(1 - t, 0.8) + 0.01, -0.2 * r - t * depth));
    }
    const rock = new THREE.Mesh(helpers.displace(new THREE.LatheGeometry(pts, 40), { amount: 0.12 * r, frequency: 2.2 / r, seed: seed + 3 }), mats.rock);
    g.add(top, soil, rock);
    return g;
  }

  function lighthouse() {
    const g = new THREE.Group();
    const prof = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      prof.push(new THREE.Vector2(0.22 - 0.07 * t + 0.015 * Math.sin(t * Math.PI), t * 1.5));
    }
    const tower = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), mats.tower);
    const base = new THREE.Mesh(new RoundedBoxGeometry(0.56, 0.12, 0.56, 3, 0.03), mats.rock);
    base.position.y = 0.04;
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.2, 0.05, 40), mats.trim);
    deck.position.y = 1.52;
    // 手すり：細い柱を merge して1メッシュに
    const rails = [];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const post = new THREE.CylinderGeometry(0.006, 0.006, 0.1, 6);
      post.translate(Math.cos(a) * 0.235, 1.595, Math.sin(a) * 0.235);
      rails.push(post);
    }
    const ring = new THREE.TorusGeometry(0.235, 0.008, 6, 48);
    ring.rotateX(Math.PI / 2);
    ring.translate(0, 1.645, 0);
    rails.push(ring);
    const railing = new THREE.Mesh(mergeGeometries(rails), mats.trim);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.2, 24), mats.lamp);
    glass.position.y = 1.65;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.18, 32), mats.roofRed);
    roof.position.y = 1.84;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), mats.trim);
    tip.position.y = 1.95;
    const light = new THREE.PointLight("#ffc46b", 3, 3, 2);
    light.position.y = 1.65;
    g.add(base, tower, deck, railing, glass, roof, tip, light);
    return g;
  }

  function cottage() {
    const g = new THREE.Group();
    const W = 0.5, D = 0.36, H = 0.3;
    const walls = new THREE.Mesh(new RoundedBoxGeometry(W, H, D, 3, 0.02), mats.plaster);
    walls.position.y = H / 2;
    const shape = new THREE.Shape();
    shape.moveTo(-D / 2 - 0.05, 0); shape.lineTo(D / 2 + 0.05, 0); shape.lineTo(0, 0.2); shape.closePath();
    const roofGeo = new THREE.ExtrudeGeometry(shape, { depth: W + 0.08, bevelEnabled: false });
    roofGeo.translate(0, 0, -(W + 0.08) / 2);
    roofGeo.rotateY(Math.PI / 2);
    const roof = new THREE.Mesh(roofGeo, mats.tiles);
    roof.position.y = H;
    const chimney = new THREE.Mesh(new RoundedBoxGeometry(0.06, 0.16, 0.06, 2, 0.01), mats.rock);
    chimney.position.set(0.14, H + 0.14, -0.06);
    const door = new THREE.Mesh(new RoundedBoxGeometry(0.09, 0.16, 0.02, 2, 0.008), mats.wood);
    door.position.set(-0.08, 0.08, D / 2 + 0.005);
    g.add(walls, roof, chimney, door);
    for (const x of [0.07, 0.17]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.012), mats.window);
      win.position.set(x, 0.17, D / 2 + 0.004);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.012, 0.02), mats.wood);
      frame.position.set(x, 0.13, D / 2 + 0.01);
      g.add(win, frame);
    }
    const lamp = new THREE.PointLight("#ffb054", 0.6, 1.2, 2);
    lamp.position.set(0.12, 0.17, D / 2 + 0.12);
    g.add(lamp);
    return g;
  }

  function pine(h, seed) {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.026, h * 0.3, 7), mats.wood);
    trunk.position.y = h * 0.15;
    g.add(trunk);
    for (let i = 0; i < 3; i++) {
      const r = h * (0.32 - i * 0.07), ch = h * (0.42 - i * 0.06);
      const cone = new THREE.Mesh(helpers.displace(new THREE.ConeGeometry(r, ch, 9, 2), { amount: r * 0.08, frequency: 6, seed: seed + i }), i % 2 ? mats.leaf2 : mats.leaf);
      cone.position.y = h * 0.25 + i * h * 0.22 + ch / 2;
      g.add(cone);
    }
    return g;
  }

  function roundTree(s, seed) {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.015 * s, 0.025 * s, 0.14 * s, 7), mats.wood);
    trunk.position.y = 0.07 * s;
    const crown = new THREE.Mesh(helpers.displace(new THREE.IcosahedronGeometry(0.1 * s, 2), { amount: 0.025 * s, frequency: 18 / s, seed }), mats.leaf2);
    crown.position.y = 0.2 * s;
    g.add(trunk, crown);
    return g;
  }

  function cloud(s, seed) {
    const parts = [];
    for (let i = 0; i < 5; i++) {
      const r = (0.08 + rand() * 0.05) * s;
      const geo = new THREE.IcosahedronGeometry(r, 2);
      geo.translate((i - 2) * 0.075 * s, rand() * 0.03 * s, (rand() - 0.5) * 0.05 * s);
      parts.push(geo);
    }
    return new THREE.Mesh(helpers.displace(mergeGeometries(parts), { amount: 0.01 * s, frequency: 10, seed }), mats.cloud);
  }

  // ---------- 組み立て（縦長に積む。+z が見る人の側） ----------
  const main = island(0.95, 1.1, 1);
  root.add(main);

  const lh = lighthouse();
  lh.position.set(0.32, 0, -0.18);
  root.add(lh);

  const house = cottage();
  house.position.set(-0.3, 0, 0.12);
  house.rotation.y = 0.35;
  root.add(house);

  [[-0.62, -0.25, 0.42], [-0.55, 0.42, 0.34], [0.68, 0.3, 0.3]].forEach(([x, z, h], i) => {
    const p = pine(h, 10 + i);
    p.position.set(x, 0, z);
    root.add(p);
  });

  // 飛び石の小道
  for (let i = 0; i < 6; i++) {
    const s = new THREE.Mesh(helpers.displace(new THREE.CylinderGeometry(0.06, 0.065, 0.02, 10), { amount: 0.008, frequency: 20, seed: 40 + i }), mats.rock);
    s.position.set(-0.05 + i * 0.07, 0.005, 0.5 - i * 0.1);
    s.rotation.y = rand() * Math.PI;
    root.add(s);
  }

  // 上の小島（木とランタン）
  const upper = island(0.34, 0.45, 7);
  upper.position.set(-0.45, 1.35, -0.05);
  root.add(upper);
  const t1 = roundTree(1.3, 21);
  t1.position.set(-0.5, 1.35, -0.08);
  root.add(t1);

  // 下の小さな岩の島
  const lower = island(0.22, 0.3, 13);
  lower.position.set(0.6, -1.05, 0.25);
  root.add(lower);
  const t2 = roundTree(0.8, 33);
  t2.position.set(0.58, -1.05, 0.25);
  root.add(t2);

  // 雲
  const c1 = cloud(1.2, 5); c1.position.set(0.55, 1.15, 0.1); root.add(c1);
  const c2 = cloud(0.9, 6); c2.position.set(-0.7, 0.55, 0.3); root.add(c2);

  return {
    root,
    title: "Lighthouse Isles at Dusk",
    theme: "A striped lighthouse and a keeper's cottage on stacked floating islands at dusk.",
    mood: {
      sunAzimuth: -40, sunElevation: 18, sunColor: "#ffb38a", sunIntensity: 2.2,
      ambientColor: "#8f8fd8", bloom: 0.55, tint: "#fff3ea", background: "#2a2140",
    },
  };
}
