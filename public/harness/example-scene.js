// お手本の生成モジュール：「真夜中の古書店の一角」（室内の切り取り）
// LLM へのプロンプトに見本として入れ、LLM が使えないときの代わり（mock）にも使う。
// 見せたいのは「コードの組み立て方と作り込みの水準」。題材・構図・配色は真似させない（codegen.ts のプロンプト参照）。
// 約束：import は書かない。必要なものはすべて ctx から受け取る。

export default function build(ctx) {
  const { THREE, addons, helpers } = ctx;
  const { RoundedBoxGeometry, mergeGeometries } = addons;
  const rand = helpers.rng(1124);
  const root = new THREE.Group();
  root.name = "Midnight_Bookshop_Corner";

  // ---------- テクスチャ（canvas に描く。凹凸は normalFromHeight で法線マップに） ----------
  function woodSet(base, repeat) {
    const { canvas: c, ctx: g } = helpers.canvas(256);
    const { canvas: h, ctx: hg } = helpers.canvas(256);
    g.fillStyle = base; g.fillRect(0, 0, 256, 256);
    hg.fillStyle = "#808080"; hg.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 70; i++) {
      const y = rand() * 256, amp = 2 + rand() * 6, a = 0.08 + rand() * 0.12;
      g.strokeStyle = `rgba(40,22,12,${a})`; hg.strokeStyle = `rgba(30,30,30,${a * 2})`;
      g.lineWidth = hg.lineWidth = 1 + rand() * 2;
      for (const ctx2 of [g, hg]) {
        ctx2.beginPath();
        for (let x = 0; x <= 256; x += 8) ctx2.lineTo(x, y + Math.sin(x * 0.03 + i) * amp);
        ctx2.stroke();
      }
    }
    return { map: helpers.texture(c, { repeat }), normalMap: helpers.normalFromHeight(h, { strength: 2, repeat }) };
  }

  function wallpaperSet() {
    const { canvas: c, ctx: g } = helpers.canvas(256);
    g.fillStyle = "#2f3b4f"; g.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 32) {
      g.fillStyle = "rgba(255,255,255,0.05)"; g.fillRect(x, 0, 14, 256);
      for (let y = 16; y < 256; y += 32) {
        g.fillStyle = "rgba(214,190,120,0.35)";
        g.beginPath(); g.moveTo(x + 7, y - 5); g.lineTo(x + 11, y); g.lineTo(x + 7, y + 5); g.lineTo(x + 3, y); g.fill();
      }
    }
    return { map: helpers.texture(c, { repeat: [2, 3] }) };
  }

  /** 本の背表紙：色帯と金の線。1枚のテクスチャを全部の本で使い回す */
  function spineSet() {
    const { canvas: c, ctx: g } = helpers.canvas(256, 64);
    const cols = ["#7a2e2e", "#2e4a6b", "#3d5c3a", "#7b5a2a", "#4b3a63", "#a0643a", "#264d4d", "#6b2f4f"];
    cols.forEach((col, i) => {
      g.fillStyle = col; g.fillRect(i * 32, 0, 32, 64);
      g.fillStyle = "rgba(230,200,120,0.85)";
      g.fillRect(i * 32 + 4, 10, 24, 2); g.fillRect(i * 32 + 4, 50, 24, 2);
      g.fillRect(i * 32 + 10, 24, 12, 8);
    });
    return { map: helpers.texture(c) };
  }

  // ---------- マテリアル（使い回す） ----------
  const mats = {
    floor: new THREE.MeshStandardMaterial({ name: "Floor_Oak", ...woodSet("#6a4a33", [3, 3]), roughness: 0.75 }),
    shelf: new THREE.MeshStandardMaterial({ name: "Shelf_Walnut", ...woodSet("#4a2f22", [1, 4]), roughness: 0.7 }),
    wall: new THREE.MeshStandardMaterial({ name: "Wallpaper", ...wallpaperSet(), roughness: 0.95 }),
    books: new THREE.MeshStandardMaterial({ name: "Book_Spines", ...spineSet(), roughness: 0.8 }),
    paper: new THREE.MeshStandardMaterial({ name: "Paper", color: "#efe3c8", roughness: 0.95 }),
    brass: new THREE.MeshStandardMaterial({ name: "Brass", color: "#b8913f", roughness: 0.35, metalness: 0.8 }),
    shade: new THREE.MeshStandardMaterial({ name: "Lamp_Shade", color: "#3f6b55", roughness: 0.5, side: THREE.DoubleSide }),
    bulb: new THREE.MeshStandardMaterial({ name: "Bulb_Glow", color: "#fff1c4", emissive: "#ffc46b", emissiveIntensity: 3 }),
    moon: new THREE.MeshStandardMaterial({ name: "Window_Moonlight", color: "#cfe0ff", emissive: "#9fb8ff", emissiveIntensity: 0.7 }),
    frame: new THREE.MeshStandardMaterial({ name: "Window_Frame", color: "#1f2733", roughness: 0.6 }),
    cat: new THREE.MeshStandardMaterial({ name: "Cat_Fur", color: "#d9893f", roughness: 0.9 }),
    leaf: new THREE.MeshStandardMaterial({ name: "Leaves", color: "#4f8a55", roughness: 0.8, flatShading: true }),
    pot: new THREE.MeshStandardMaterial({ name: "Terracotta", color: "#b4593a", roughness: 0.85 }),
  };

  // ---------- 部品 ----------
  /** 本を1列に並べて1メッシュにまとめる（UV を背表紙の色帯に合わせる） */
  function bookRow(width, maxH, seed) {
    const r = helpers.rng(seed);
    const geos = [];
    let x = -width / 2;
    while (x < width / 2 - 0.02) {
      const w = 0.018 + r() * 0.02, h = maxH * (0.72 + r() * 0.28), d = 0.13 + r() * 0.03;
      const g = new THREE.BoxGeometry(w, h, d);
      const band = Math.floor(r() * 8) / 8;
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, band + uv.getX(i) / 8);
      const tilt = r() < 0.08 ? 0.12 : 0;
      g.rotateZ(tilt);
      g.translate(x + w / 2, h / 2, 0);
      geos.push(g);
      x += w + 0.002;
    }
    return new THREE.Mesh(mergeGeometries(geos), mats.books);
  }

  function bookshelf() {
    const g = new THREE.Group();
    const W = 0.86, H = 1.62, D = 0.2, T = 0.025;
    const side = new RoundedBoxGeometry(T, H, D, 2, 0.006);
    const l = new THREE.Mesh(side, mats.shelf); l.position.set(-W / 2, H / 2, 0);
    const rr = new THREE.Mesh(side, mats.shelf); rr.position.set(W / 2, H / 2, 0);
    const back = new THREE.Mesh(new THREE.BoxGeometry(W, H, 0.01), mats.shelf); back.position.set(0, H / 2, -D / 2);
    g.add(l, rr, back);
    const levels = 6;
    for (let i = 0; i <= levels; i++) {
      const y = 0.06 + i * ((H - 0.08) / levels);
      const board = new THREE.Mesh(new RoundedBoxGeometry(W, T, D, 2, 0.006), mats.shelf);
      board.position.set(0, y, 0);
      g.add(board);
      if (i < levels) {
        const row = bookRow(W - 0.06, (H - 0.08) / levels - 0.04, 100 + i);
        row.position.set(0, y + T / 2, 0.01);
        g.add(row);
      }
    }
    // 上に飾りの冠
    const crownShape = new THREE.Shape();
    crownShape.moveTo(-W / 2 - 0.03, 0); crownShape.lineTo(W / 2 + 0.03, 0);
    crownShape.lineTo(W / 2 + 0.03, 0.03); crownShape.quadraticCurveTo(0, 0.12, -W / 2 - 0.03, 0.03); crownShape.closePath();
    const crown = new THREE.Mesh(new THREE.ExtrudeGeometry(crownShape, { depth: D + 0.02, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.005, bevelSegments: 1, curveSegments: 12 }), mats.shelf);
    crown.position.set(0, H, -D / 2 - 0.01);
    g.add(crown);
    return g;
  }

  /** 積み上げる本の表紙（無地の布張り。色は少数に絞って統一感を出す） */
  const coverMats = ["#7a2e2e", "#2e4a6b", "#3d5c3a", "#7b5a2a", "#4b3a63"].map(
    (c, i) => new THREE.MeshStandardMaterial({ name: `Book_Cover_${i}`, color: c, roughness: 0.75 }),
  );

  /** 床に積み上げた本の塔（少しずつずらして回す） */
  function bookStack(n, seed) {
    const r = helpers.rng(seed);
    const g = new THREE.Group();
    let y = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.16 + r() * 0.06, d = 0.11 + r() * 0.04, h = 0.025 + r() * 0.02;
      const cover = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, 0.004), coverMats[Math.floor(r() * coverMats.length)]);
      const pages = new THREE.Mesh(new THREE.BoxGeometry(w - 0.01, h * 0.8, d - 0.006), mats.paper);
      const b = new THREE.Group();
      b.add(cover, pages);
      pages.position.x = 0.004;
      b.position.set((r() - 0.5) * 0.03, y + h / 2, (r() - 0.5) * 0.03);
      b.rotation.y = (r() - 0.5) * 0.6;
      g.add(b);
      y += h;
    }
    return { group: g, height: y };
  }

  function archedWindow() {
    const g = new THREE.Group();
    const w = 0.34, h = 0.62;
    const s = new THREE.Shape();
    s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, h - w / 2);
    s.absarc(0, h - w / 2, w / 2, 0, Math.PI, false); s.closePath();
    const hole = new THREE.Path();
    const iw = w - 0.04;
    hole.moveTo(-iw / 2, 0.02); hole.lineTo(iw / 2, 0.02); hole.lineTo(iw / 2, h - w / 2);
    hole.absarc(0, h - w / 2, iw / 2, 0, Math.PI, false); hole.closePath();
    s.holes.push(hole);
    const frame = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: false, curveSegments: 20 }), mats.frame);
    const glassShape = new THREE.Shape(hole.getPoints(20));
    const glass = new THREE.Mesh(new THREE.ShapeGeometry(glassShape, 20), mats.moon);
    glass.position.z = 0.01;
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.012, h - 0.04, 0.02), mats.frame);
    mullion.position.set(0, h / 2, 0.02);
    const transom = new THREE.Mesh(new THREE.BoxGeometry(iw, 0.012, 0.02), mats.frame);
    transom.position.set(0, h * 0.45, 0.02);
    g.add(frame, glass, mullion, transom);
    return g;
  }

  function pendantLamp(drop) {
    const g = new THREE.Group();
    const cord = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, drop, 0), new THREE.Vector3(0.01, drop * 0.5, 0), new THREE.Vector3(0, 0.12, 0),
    ]), 12, 0.004, 5), mats.frame);
    const prof = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      prof.push(new THREE.Vector2(0.02 + 0.11 * Math.pow(t, 1.6), 0.12 - t * 0.1));
    }
    const shade = new THREE.Mesh(new THREE.LatheGeometry(prof, 28), mats.shade);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.004, 6, 32), mats.brass);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.02;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.03, 14, 10), mats.bulb);
    bulb.position.y = 0.04;
    const light = new THREE.PointLight("#ffc46b", 2.5, 2.5, 2);
    light.position.y = 0.0;
    g.add(cord, shade, rim, bulb, light);
    return g;
  }

  /** 丸くなって眠る猫：つぶした球を displace で有機的に。しっぽは Tube */
  function sleepingCat() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(helpers.displace(new THREE.SphereGeometry(0.09, 24, 16), { amount: 0.008, frequency: 14, seed: 7 }), mats.cat);
    body.scale.set(1.25, 0.6, 1);
    body.position.y = 0.05;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.045, 18, 12), mats.cat);
    head.position.set(0.085, 0.06, 0.04);
    const earGeo = new THREE.ConeGeometry(0.016, 0.03, 6);
    const e1 = new THREE.Mesh(earGeo, mats.cat); e1.position.set(0.075, 0.105, 0.03); e1.rotation.z = 0.3;
    const e2 = new THREE.Mesh(earGeo, mats.cat); e2.position.set(0.105, 0.1, 0.055); e2.rotation.z = -0.3;
    const tail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.1, 0.03, -0.02), new THREE.Vector3(-0.08, 0.02, 0.08), new THREE.Vector3(0.02, 0.02, 0.1), new THREE.Vector3(0.07, 0.025, 0.08),
    ]), 16, 0.014, 6), mats.cat);
    g.add(body, head, e1, e2, tail);
    return g;
  }

  function pottedPlant() {
    const g = new THREE.Group();
    const prof = [new THREE.Vector2(0.04, 0), new THREE.Vector2(0.055, 0.02), new THREE.Vector2(0.06, 0.09), new THREE.Vector2(0.066, 0.1), new THREE.Vector2(0.06, 0.1)];
    g.add(new THREE.Mesh(new THREE.LatheGeometry(prof, 20), mats.pot));
    const leaves = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2, len = 0.12 + rand() * 0.08;
      const leaf = new THREE.SphereGeometry(0.02, 6, 4);
      leaf.scale(1, 0.25, 2.2);
      leaf.translate(0, 0, len * 0.5);
      leaf.rotateX(-0.6 - rand() * 0.4);
      leaf.rotateY(a);
      leaf.translate(0, 0.1, 0);
      leaves.push(leaf);
    }
    g.add(new THREE.Mesh(mergeGeometries(leaves), mats.leaf));
    return g;
  }

  // ---------- 組み立て（縦長の枠を、背の高い本棚と本の塔で使い切る。+z が見る人の側） ----------
  const floor = new THREE.Mesh(new RoundedBoxGeometry(1.0, 0.05, 0.9, 3, 0.01), mats.floor);
  floor.position.y = -0.025;
  root.add(floor);

  const wall = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.8, 0.03), mats.wall);
  wall.position.set(0, 0.9, -0.44);
  const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.8, 0.9), mats.wall);
  sideWall.position.set(-0.5, 0.9, 0);
  root.add(wall, sideWall);

  const shelf = bookshelf();
  shelf.scale.setScalar(0.62);
  shelf.position.set(-0.2, 0, -0.32);
  root.add(shelf);

  const win = archedWindow();
  win.position.set(0.28, 0.75, -0.42);
  root.add(win);

  const tall = bookStack(16, 501);
  tall.group.position.set(0.22, 0, 0.12);
  root.add(tall.group);
  const short = bookStack(7, 502);
  short.group.position.set(-0.05, 0, 0.26);
  root.add(short.group);

  const cat = sleepingCat();
  cat.position.set(0.22, tall.height, 0.12);
  cat.rotation.y = -0.4;
  root.add(cat);

  const plant = pottedPlant();
  plant.position.set(0.3, 0.75, -0.36);
  root.add(plant);

  const lamp = pendantLamp(0.42);
  lamp.position.set(0.05, 1.32, 0.0);
  root.add(lamp);

  // 床に開いたままの1冊（小さな物語の手がかり）
  const open = new THREE.Group();
  for (const s of [-1, 1]) {
    const page = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.006, 0.12), mats.paper);
    page.position.set(s * 0.047, 0.006, 0); page.rotation.z = -s * 0.08;
    open.add(page);
  }
  open.position.set(-0.22, 0, 0.32); open.rotation.y = 0.5;
  root.add(open);

  return {
    root,
    title: "Midnight Bookshop Corner",
    theme: "A cat asleep on a tower of books in a quiet bookshop corner, lit by a green lamp and the moon.",
    mood: {
      sunAzimuth: 30, sunElevation: 40, sunColor: "#a9bfff", sunIntensity: 1.2,
      ambientColor: "#5a6488", bloom: 0.5, tint: "#fff4e6", background: "#141a26",
    },
  };
}
