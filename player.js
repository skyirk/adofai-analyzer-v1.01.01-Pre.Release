/* ADOFAI 맵 테스트 플레이어 (오토 재생 전용)
   .adofai 파일을 읽어 타일/공/연출 이벤트를 Canvas 로 재생합니다.
   - 지원: 타일 배치(angleData / pathData), SetSpeed, Twirl, Pause, Hold, 미드스핀,
           MoveCamera, MoveTrack, PositionTrack, ColorTrack, RecolorTrack, Flash, SetFilter(일부),
           Bloom(근사), ShakeScreen, CustomBackground(색), 트랙 등장/퇴장 애니메이션(근사)
   - 미지원: 데코레이션(이미지/텍스트), 배경 이미지, 일부 필터, 3인 이상 멀티플래닛, 조건부 이벤트 등 */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const D2R = Math.PI / 180;
  const mod = (a, m) => ((a % m) + m) % m;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- 이징 ---------- */
  const bounceOut = (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  };
  const BASE = {
    Sine: (t) => 1 - Math.cos((t * Math.PI) / 2), Quad: (t) => t * t, Cubic: (t) => t ** 3,
    Quart: (t) => t ** 4, Quint: (t) => t ** 5, Expo: (t) => (t === 0 ? 0 : 2 ** (10 * t - 10)),
    Circ: (t) => 1 - Math.sqrt(1 - t * t),
    Back: (t) => { const c = 1.70158; return (c + 1) * t ** 3 - c * t * t; },
    Elastic: (t) => (t === 0 ? 0 : t === 1 ? 1 : -(2 ** (10 * t - 10)) * Math.sin((t * 10 - 10.75) * ((2 * Math.PI) / 3))),
    Bounce: (t) => 1 - bounceOut(1 - t),
  };
  const easeCache = {};
  function easeFn(name) {
    if (!name || name === "Linear") return (t) => t;
    if (easeCache[name]) return easeCache[name];
    const m = /^(InOut|In|Out)(.+)$/.exec(name);
    let f = (t) => t;
    if (m && BASE[m[2]]) {
      const b = BASE[m[2]];
      if (m[1] === "In") f = b;
      else if (m[1] === "Out") f = (t) => 1 - b(1 - t);
      else f = (t) => (t < 0.5 ? b(2 * t) / 2 : 1 - b(2 - 2 * t) / 2);
    }
    return (easeCache[name] = f);
  }

  /* ---------- 색 ---------- */
  function hex(v, fallback) {
    if (typeof v !== "string") return fallback;
    const h = v.replace("#", "");
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return fallback;
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  const css = (c, alphaMul = 1) => `rgba(${c.r},${c.g},${c.b},${(c.a * alphaMul).toFixed(3)})`;
  const mix = (a, b, t) => ({ r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t), a: 1 });
  const bool = (v, def = false) => (v === undefined || v === null ? def : v === true || v === "Enabled" || v === "true");

  /* ---------- 파일 파싱 ---------- */
  const PATH = { R: 0, p: 15, J: 30, E: 45, T: 60, o: 75, U: 90, q: 105, G: 120, Q: 135, H: 150, W: 165, L: 180, x: 195, N: 210, Z: 225, F: 240, V: 255, D: 270, Y: 285, B: 300, C: 315, M: 330, A: 345, "!": 999 };
  function parseAdofai(text) {
    text = text.replace(/^﻿/, "");
    try { return JSON.parse(text); } catch (e) { /* 뒤쪽 쉼표·문자열 속 줄바꿈 허용 */ }
    // 문자열 안의 날 제어문자(줄바꿈 등)를 이스케이프 (SetText 등에 들어 있는 경우가 있음)
    let o = "", inStr = false, esc = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], c = ch.charCodeAt(0);
      if (inStr) {
        if (esc) { esc = false; o += ch; }
        else if (ch === "\\") { esc = true; o += ch; }
        else if (ch === '"') { inStr = false; o += ch; }
        else if (c < 32) o += c === 10 ? "\\n" : c === 13 ? "\\r" : c === 9 ? "\\t" : "\\u" + c.toString(16).padStart(4, "0");
        else o += ch;
      } else { if (ch === '"') inStr = true; o += ch; }
    }
    return JSON.parse(o.replace(/,(\s*[}\]])/g, "$1"));
  }
  function getAngles(m) {
    if (Array.isArray(m.angleData)) return m.angleData.map(Number);
    if (typeof m.pathData === "string") return [...m.pathData].map((c) => (c in PATH ? PATH[c] : 0));
    throw new Error("angleData / pathData 가 없는 파일입니다.");
  }

  /* ---------- 지원 이벤트 ---------- */
  const L_isText = (d) => !!d.text;
  const VIEW_TILES = 6.3; // 줌 100 에서 화면 세로에 보이는 타일 수(원본은 10, 타일이 더 크게 보이도록 7)
  const SUPPORTED = new Set(["SetSpeed", "Twirl", "Pause", "Hold", "MoveCamera", "MoveTrack", "PositionTrack", "ColorTrack", "RecolorTrack", "Flash", "SetFilter", "Bloom", "ShakeScreen", "CustomBackground", "MoveDecorations", "AddDecoration", "AddText", "AddObject", "SetObject", "SetText", "RepeatEvents", "ScalePlanets", "ScaleRadius", "AnimateTrack", "SetFilterAdvanced", "ScreenTile", "ScreenScroll", "HallOfMirrors", "SetParticle", "EmitParticle", "SetConditionalEvents", "SetInputEvent", "SetDefaultText"]);
  const HARMLESS = new Set(["EditorComment", "Bookmark", "SetHitsound", "Checkpoint", "SetFrameRate", "SetFloorIcon", "ScaleMargin", "Hide", "PlaySound"]);
  // 필터 이름 -> 효과 종류 (기본 SetFilter 와 SetFilterAdvanced 의 CameraFilterPack_* 공통)
  const FX_BASIC = { Grayscale: "gray", Sepia: "sepia", Invert: "invert", Blur: "blur", GaussianBlur: "blur", BlurFocus: "blur", Waves: "wave", LightWater: "wave", Aberration: "aberr", Static: "noise", Grain: "noise", Compression: "pixel", Contrast: "contrast", Sharpen: "contrast", VHS: "vhs", NightVision: "night", Neon: "neon", Funk: "funk", Glitch: "glitch", Pixelate: "pixel", Mosaic: "pixel" };
  function fxKindOf(name) {
    if (FX_BASIC[name]) return FX_BASIC[name];
    const n = String(name || "").replace(/^CameraFilterPack_/, "");
    if (/^Blur_/.test(n)) return "blur";
    if (/Distortion_Wave|Light_Water|Water/.test(n)) return "wave";
    if (/Chromatic|Chromatical|Aberration/.test(n)) return "aberr";
    if (/TV_VHS|VHS/.test(n)) return "vhs";
    if (/Glitch/.test(n)) return "glitch";
    if (/WideScreenHorizontal/.test(n)) return "barsH";
    if (/WideScreenVertical/.test(n)) return "barsV";
    if (/Artefact|Noise|Grain|Static/.test(n)) return "noise";
    if (/Contrast|ColorPerfection/.test(n)) return "contrast";
    return null;
  }
  function parseProps(p) {
    if (p && typeof p === "object") return p;
    if (typeof p !== "string" || !p.trim()) return {};
    try { return JSON.parse("{" + p.replace(/^\s*\{|\}\s*$/g, "") + "}"); } catch (e) { return {}; }
  }
  const FILTER_CSS = {
    Grayscale: (i) => `grayscale(${i}%)`, Sepia: (i) => `sepia(${i}%)`, Invert: (i) => `invert(${i}%)`,
    Blur: (i) => `blur(${(i / 100) * 8}px)`, BlurFocus: (i) => `blur(${(i / 100) * 5}px)`,
    NightVision: (i) => `grayscale(${i}%) sepia(${i * 0.4}%) hue-rotate(60deg) brightness(1.2)`,
    Neon: (i) => `saturate(${100 + i * 1.5}%) contrast(${100 + i * 0.3}%)`,
    Funk: (i) => `hue-rotate(${i * 3.6}deg)`,
  };

  /* ---------- 레벨 빌드 ---------- */
  function buildLevel(m) {
    const S = m.settings || {};
    const ang = getAngles(m);
    const n = ang.length + 1;
    if (n < 2) throw new Error("타일이 너무 적습니다.");
    const actions = Array.isArray(m.actions) ? m.actions : [];
    const byFloor = Array.from({ length: n }, () => []);
    for (const a of actions) {
      const f = a.floor | 0;
      if (f >= 0 && f < n) byFloor[f].push(a);
    }

    // 방향/위치
    const eff = new Array(n - 1), mid = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      mid[i] = ang[i] === 999;
      eff[i] = mid[i] ? mod((i > 0 ? eff[i - 1] : 0) + 180, 360) : mod(ang[i], 360);
    }
    const IX = new Float64Array(n), IY = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) {
      IX[i + 1] = IX[i] + Math.cos(eff[i] * D2R);
      IY[i + 1] = IY[i] + Math.sin(eff[i] * D2R);
    }
    // PositionTrack: 위치 오프셋은 이후 타일에도 이어지고(justThisTile 제외), 그 타일만 옮기는 경우도 있음
    const X = new Float64Array(n), Y = new Float64Array(n), SHX = new Float64Array(n), SHY = new Float64Array(n);
    {
      let px = 0, py = 0;
      for (let i = 0; i < n; i++) {
        let jx = 0, jy = 0;
        for (const ev of byFloor[i]) {
          if (ev.eventType !== "PositionTrack" || bool(ev.editorOnly) || ev.active === false || !Array.isArray(ev.positionOffset)) continue;
          const ox = Number(ev.positionOffset[0]) || 0, oy = Number(ev.positionOffset[1]) || 0;
          if (bool(ev.justThisTile)) { jx += ox; jy += oy; } else { px += ox; py += oy; }
        }
        X[i] = IX[i] + px + jx; Y[i] = IY[i] + py + jy;
      }
      for (let i = 0; i < n - 1; i++) { SHX[i] = X[i + 1] - X[i] - (IX[i + 1] - IX[i]); SHY[i] = Y[i + 1] - Y[i] - (IY[i + 1] - IY[i]); }
    }
    const aIn = new Float64Array(n), aOut = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      aIn[i] = i === 0 ? 180 : mod(eff[i - 1] + 180, 360);
      aOut[i] = i < n - 1 ? eff[i] : mod(aIn[i] + 180, 360);
    }

    // 시간 계산
    const T = new Float64Array(n), bpmAt = new Float64Array(n);
    const cw = new Uint8Array(n), delta = new Float64Array(n), waitT = new Float64Array(n), rotT = new Float64Array(n);
    let bpm = Number(S.bpm) > 0 ? Number(S.bpm) : 100, dirCW = true;
    const ticon = new Uint8Array(n); // 타일 위 이벤트 아이콘: 1 회전방향(Twirl), 2 빨라짐, 3 느려짐
    for (let i = 0; i < n; i++) {
      let pause = 0, hold = 0; const bpm0 = bpm; let tw = false;
      for (const ev of byFloor[i]) {
        if (ev.eventType === "SetSpeed") {
          if (ev.speedType === "Multiplier") bpm *= Number(ev.bpmMultiplier) || 1;
          else if (Number(ev.beatsPerMinute) > 0) bpm = Number(ev.beatsPerMinute);
        } else if (ev.eventType === "Twirl") { dirCW = !dirCW; tw = true; }
        else if (ev.eventType === "Pause") pause += Number(ev.duration) || 0;
        else if (ev.eventType === "Hold") hold += Number(ev.duration) || 0;
      }
      bpmAt[i] = bpm; cw[i] = dirCW ? 1 : 0;
      if (tw) ticon[i] = 1; else if (bpm > bpm0 * 1.0001) ticon[i] = 2; else if (bpm < bpm0 * 0.9999) ticon[i] = 3;
      const beat = 60 / bpm;
      let d = 0;
      if (i < n - 1) {
        if (!mid[i]) {
          d = dirCW ? mod(aIn[i] - aOut[i], 360) : mod(aOut[i] - aIn[i], 360);
          if (d < 1e-6) d = 360;
          d += hold * 360;
        }
        delta[i] = d; waitT[i] = pause * beat; rotT[i] = (d / 180) * beat;
        T[i + 1] = T[i] + waitT[i] + rotT[i];
      }
    }

    // 이벤트 시간
    const beatAt = (f) => 60 / bpmAt[f];
    const evT = (ev) => T[ev.floor | 0] + ((Number(ev.angleOffset) || 0) / 180) * beatAt(ev.floor | 0);
    const evDur = (ev) => Math.max(0, Number(ev.duration) || 0) * beatAt(ev.floor | 0);
    const tileRef = (arr, floor, dflt) => {
      if (!Array.isArray(arr)) return clamp(dflt, 0, n - 1);
      const k = Number(arr[0]) || 0, ref = arr[1];
      const base = ref === "Start" ? 0 : ref === "End" ? n - 1 : floor;
      return clamp(base + k, 0, n - 1);
    };

    // 정적 트랙 색 / 위치
    const baseColor1 = hex(S.trackColor, hex("debb7b")), baseColor2 = hex(S.secondaryTrackColor, hex("ffffff"));
    let cur = { type: S.trackColorType || "Single", c1: baseColor1, c2: baseColor2, style: S.trackStyle || "Standard" };
    const colMode = new Array(n), col1 = new Array(n), col2 = new Array(n), tstyle = new Array(n);
    const base = { dx: new Float32Array(n), dy: new Float32Array(n), rot: new Float32Array(n), sx: new Float32Array(n).fill(1), sy: new Float32Array(n).fill(1), op: new Float32Array(n).fill(1) };
    for (let i = 0; i < n; i++) {
      for (const ev of byFloor[i]) {
        if (ev.eventType === "ColorTrack") {
          cur = {
            type: ev.trackColorType || cur.type, c1: hex(ev.trackColor, cur.c1), c2: hex(ev.secondaryTrackColor, cur.c2),
            style: ev.trackStyle || cur.style,
          };
        } else if (ev.eventType === "PositionTrack" && !bool(ev.editorOnly)) {
          if (typeof ev.rotation === "number") base.rot[i] = ev.rotation;
          if (typeof ev.opacity === "number") base.op[i] = ev.opacity / 100;
          if (typeof ev.scale === "number") { base.sx[i] = base.sy[i] = ev.scale / 100; }
          else if (Array.isArray(ev.scale)) { base.sx[i] = (Number(ev.scale[0]) || 100) / 100; base.sy[i] = (Number(ev.scale[1]) || 100) / 100; }
        }
      }
      colMode[i] = cur.type; col1[i] = cur.c1; col2[i] = cur.c2; tstyle[i] = cur.style;
    }

    // 동적 이벤트
    const timed = [], cams = [], flashes = [], shakes = [], filtEv = [], bloomEv = [], bgEv = [], partEv = [], partBurst = [], defText = [];
    const typeCount = {}, unsupportedFilters = new Set();
    const byT = (a, b) => a.t - b.t;
    for (const ev of actions) typeCount[ev.eventType] = (typeCount[ev.eventType] || 0) + 1;
    // 태그가 붙은 이벤트는 RepeatEvents 가 불러줄 때만 실행됨
    const tagged = [], items = [];
    for (const ev of actions) {
      const f0 = ev.floor | 0;
      if (!(f0 >= 0 && f0 < n)) continue;
      const tg = typeof ev.eventTag === "string" ? ev.eventTag.trim() : "";
      if (tg && ev.eventType !== "RepeatEvents") tagged.push({ ev, tags: tg.split(/\s+/) });
      else items.push({ ev, t: evT(ev) });
    }
    // 판정 조건 이벤트(SetConditionalEvents): 오토 재생은 항상 퍼펙트 -> 그 타일부터 다음 설정 전까지, 타일마다 perfectTag/hitTag 이벤트 실행
    {
      const ces = actions.filter((a) => a.eventType === "SetConditionalEvents" && (a.floor | 0) >= 0).sort((a, b) => (a.floor | 0) - (b.floor | 0));
      const byTag = new Map();
      for (const tg of tagged) for (const x of tg.tags) { if (!byTag.has(x)) byTag.set(x, []); byTag.get(x).push(tg.ev); }
      for (let ci = 0; ci < ces.length; ci++) {
        const ce = ces[ci], f1 = Math.min(n, ci + 1 < ces.length ? ces[ci + 1].floor | 0 : n);
        const tags = [];
        for (const key of ["perfectTag", "hitTag", "earlyPerfectTag"]) { const v = String(ce[key] || "").trim(); if (v && v !== "NONE") tags.push(...v.split(/\s+/)); }
        const evs = []; for (const tgn of new Set(tags)) for (const e of byTag.get(tgn) || []) evs.push(e);
        if (!evs.length) continue;
        for (let g = Math.max(0, ce.floor | 0); g < f1; g++) { if (items.length > 900000) break; const tg0 = T[g]; for (const e of evs) items.push({ ev: e, t: tg0 + (Number(e.angleOffset) || 0) / 180 * (60 / bpmAt[Math.min(g, n - 1)]) * 0 }); }
      }
    }
    // 입력 이벤트(SetInputEvent): 오토 재생은 타일을 밟는 순간(정확한 박자)에 키를 누른다.
    // 키 입력(Any/Down)마다 "그 시각 이전에 가장 마지막으로 설정된" targetEventTag 이벤트를 실행한다. (NONE 이면 아무것도 안 함)
    {
      const ins = items.filter((it) => it.ev.eventType === "SetInputEvent" && String(it.ev.target || "Any") === "Any" && String(it.ev.state || "Down") === "Down").sort((x, y) => x.t - y.t);
      if (ins.length) {
        const byTag2 = new Map();
        for (const tg of tagged) for (const x of tg.tags) { if (!byTag2.has(x)) byTag2.set(x, []); byTag2.get(x).push(tg.ev); }
        let ptr = -1;
        for (let g = 1; g < n && items.length <= 900000; g++) {
          if (mid[g]) continue;
          const th = T[g];
          while (ptr + 1 < ins.length && ins[ptr + 1].t <= th + 1e-6) ptr++;
          if (ptr < 0) continue;
          const tag = String(ins[ptr].ev.targetEventTag || "").trim();
          if (!tag || tag === "NONE") continue;
          for (const tn of new Set(tag.split(/\s+/))) for (const e of byTag2.get(tn) || []) items.push({ ev: e, t: th });
        }
      }
    }
    for (const re of actions) {
      if (re.eventType !== "RepeatEvents" || items.length > 900000) continue;
      const F = re.floor | 0, rt = String(re.tag || "").split(/\s+/).filter(Boolean);
      if (!rt.length) continue;
      const fc = Math.max(1, Number(re.floorCount) || 1), reps = clamp(Number(re.repetitions) || 0, 0, 2000), iv = Number(re.interval) || 1;
      for (const tg of tagged) {
        const f0 = tg.ev.floor | 0;
        if (f0 < F || f0 >= F + fc || !tg.tags.some((x) => rt.includes(x))) continue;
        if (bool(re.executeOnCurrentFloor)) items.push({ ev: tg.ev, t: evT(tg.ev) });
        for (let k = 1; k <= reps; k++) {
          if (re.repeatType === "Beat") items.push({ ev: tg.ev, t: evT(tg.ev) + k * iv * beatAt(f0) });
          else { const f2 = f0 + k * iv; if (f2 >= n) break; const ev2 = { ...tg.ev, floor: f2 }; items.push({ ev: ev2, t: evT(ev2) }); }
        }
      }
    }
    items.sort(byT);
    for (const it of items) {
      const ev = it.ev, type = ev.eventType, t = it.t, dur = evDur(ev), f = ev.floor | 0;
      switch (type) {
        case "MoveTrack": timed.push({ t, dur, kind: "move", ev, a: tileRef(ev.startTile, f, f), b: tileRef(ev.endTile, f, f), ease: easeFn(ev.ease) }); break;
        case "RecolorTrack": timed.push({ t, dur: 0, kind: "recolor", ev, a: tileRef(ev.startTile, f, f), b: tileRef(ev.endTile, f, f) }); break;
        case "MoveCamera": cams.push({ t, dur, ev, floor: f, ease: easeFn(ev.ease) }); break;
        case "Flash": flashes.push({ t, dur, ev, ease: easeFn(ev.ease) }); break;
        case "ShakeScreen": shakes.push({ t, dur, ev }); break;
        case "SetFilter": filtEv.push({ t, ev }); break;
        case "Bloom": bloomEv.push({ t, ev }); break;
        case "CustomBackground": bgEv.push({ t, ev }); break;
        case "SetParticle": partEv.push({ t, ev }); break;
        case "EmitParticle": partBurst.push({ t, ev }); break;
        case "SetDefaultText": defText.push({ t, dur: evDur(ev), ev, ease: easeFn(ev.ease) }); break;
        default: break;
      }
    }
    [timed, cams, flashes, shakes, filtEv, bloomEv, bgEv, partEv, partBurst, defText].forEach((l) => l.sort(byT));

    // 카메라 상태 (이벤트마다 도착 상태)
    const initCam = { rel: S.relativeTo || "Player", pos: Array.isArray(S.position) ? [Number(S.position[0]) || 0, Number(S.position[1]) || 0] : [0, 0], rot: Number(S.rotation) || 0, zoom: Number(S.zoom) || 100, tile: 0 };
    let prev = initCam;
    for (const c of cams) {
      const e = c.ev, p = Array.isArray(e.position) ? e.position : [];
      const rel = e.relativeTo || prev.rel;
      c.to = {
        rel, tile: c.floor,
        pos: [typeof p[0] === "number" ? p[0] : rel !== prev.rel ? 0 : prev.pos[0], typeof p[1] === "number" ? p[1] : rel !== prev.rel ? 0 : prev.pos[1]],
        rot: typeof e.rotation === "number" ? e.rotation : prev.rot,
        zoom: typeof e.zoom === "number" ? e.zoom : prev.zoom,
      };
      c.from = prev;
      prev = c.to;
    }

    // 화면 효과(필터 + 고급 필터): 이름별 구간 목록
    const fxSegs = {};
    const fxNames = new Set(items.filter((it) => it.ev.eventType === "SetFilter" || it.ev.eventType === "SetFilterAdvanced").map((it) => String(it.ev.filter)));
    for (const it of items) {
      const e = it.ev;
      if (e.eventType !== "SetFilter" && e.eventType !== "SetFilterAdvanced") continue;
      const name = String(e.filter), adv = e.eventType === "SetFilterAdvanced";
      const on = bool(e.enabled, true);
      const seg = { t: it.t, dur: evDur(e), ease: easeFn(e.ease), to: on ? (adv ? 1 : clamp(Number(e.intensity ?? 100), 0, 1000) / 100) : 0, props: adv ? parseProps(e.filterProperties) : {}, kind: fxKindOf(name) };
      (fxSegs[name] = fxSegs[name] || []).push(seg);
      if (bool(e.disableOthers)) for (const o of fxNames) if (o !== name) (fxSegs[o] = fxSegs[o] || []).push({ t: it.t, dur: 0, ease: easeFn("Linear"), to: 0, props: {}, kind: fxKindOf(o) });
    }
    for (const k of Object.keys(fxSegs)) { fxSegs[k].sort(byT); let pv = 0; for (const g of fxSegs[k]) { g.from = pv; pv = g.to; } }
    const vec2 = (v, d) => (Array.isArray(v) ? [Number(v[0]), Number(v[1])].map((x, k) => (Number.isFinite(x) ? x : d[k])) : d);
    // ScreenTile / ScreenScroll / HallOfMirrors
    const tileSegs = [], scrollSegs = [], mirrorSegs = [];
    let ptile = [1, 1], poff = [0, 0];
    for (const it of items) {
      const e = it.ev;
      if (e.eventType === "ScreenTile") { const to = vec2(e.tile, [1, 1]); tileSegs.push({ t: it.t, dur: evDur(e), ease: easeFn(e.ease), from: ptile, to }); ptile = to; }
      else if (e.eventType === "HallOfMirrors") mirrorSegs.push({ t: it.t, on: bool(e.enabled, true) });
    }
    {
      const sc = items.filter((it) => it.ev.eventType === "ScreenScroll").sort(byT);
      let lt = 0, ls = [0, 0];
      for (const it of sc) { poff = [poff[0] + ls[0] * (it.t - lt), poff[1] + ls[1] * (it.t - lt)]; ls = vec2(it.ev.scroll, [0, 0]); lt = it.t; scrollSegs.push({ t: it.t, off: poff, speed: ls }); }
    }
    tileSegs.sort(byT); mirrorSegs.sort(byT);
    // 필터 / 블룸 / 배경 상태 열
    const filtStates = [];
    let fs = {};
    for (const f of filtEv) {
      const e = f.ev, name = e.filter;
      if (bool(e.disableOthers)) fs = {};
      else fs = { ...fs };
      const on = bool(e.enabled, true);
      if (on) { fs[name] = clamp(Number(e.intensity ?? 100), 0, 100); if (!fxKindOf(name) && !FILTER_CSS[name]) unsupportedFilters.add(name); }
      else delete fs[name];
      filtStates.push(fs);
    }
    for (const nme of fxNames) if (!fxKindOf(nme) && !FILTER_CSS[nme]) unsupportedFilters.add(nme);
    const bloomStates = bloomEv.map((b) => ({ on: bool(b.ev.enabled, true), intensity: Number(b.ev.intensity ?? 100), threshold: Number(b.ev.threshold ?? 50), color: hex(b.ev.color, hex("ffffff")) }));
    const par2 = (v) => (Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : [100, 100]);
    const bgBase = { color: hex(S.backgroundColor, hex("000000")), img: S.bgImage || "", imgColor: hex(S.bgImageColor, hex("ffffff")), mode: S.bgDisplayMode || "FitToScreen", parallax: par2(S.parallax), loop: bool(S.loopBG) };
    let pb = bgBase;
    const bgStates = bgEv.map((b) => {
      const e = b.ev;
      pb = { color: hex(e.color, null) || pb.color, img: e.bgImage !== undefined ? e.bgImage : pb.img, imgColor: hex(e.imageColor, null) || pb.imgColor, mode: e.bgDisplayMode || pb.mode, parallax: e.parallax ? par2(e.parallax) : pb.parallax, loop: e.loopBG !== undefined ? bool(e.loopBG) : pb.loop };
      return pb;
    });

    // 데코레이션 / 오브젝트(AddObject: 타일·플래닛 모양)
    const decos = [];
    const DEC_KINDS = ["AddDecoration", "AddText", "AddObject"];
    const decSrc = (Array.isArray(m.decorations) ? m.decorations : []).concat(actions.filter((a) => DEC_KINDS.includes(a.eventType)));
    const v2 = (v, d) => (Array.isArray(v) ? [Number(v[0]), Number(v[1])].map((x, k) => (Number.isFinite(x) ? x : d[k])) : d);
    for (const d of decSrc) {
      const kind = d.eventType;
      if (!DEC_KINDS.includes(kind)) continue;
      typeCount[kind] = (typeCount[kind] || 0) + 1;
      const pr = v2(d.parallax, [0, 0]);
      const isPlanet = kind === "AddObject" && d.objectType === "Planet", isFloor = kind === "AddObject" && !isPlanet;
      let pcol = hex(d.planetColor, hex("ff4d4d"));
      if (isPlanet) { if (d.planetColorType === "DefaultRed") pcol = hex("ff4d4d"); else if (d.planetColorType === "DefaultBlue") pcol = hex("4d8dff"); }
      decos.push({
        text: kind === "AddText", obj: isPlanet ? "planet" : isFloor ? "floor" : "", angle: Number(d.trackAngle ?? 180), tmid: d.trackType === "Midspin",
        icon: d.trackIcon || "None", lockRot: bool(d.lockRotation, false), lockScale: bool(d.lockScale, false), blend: d.blendMode || "None", maskType: d.maskingType || "None", maskTarget: d.maskingTarget || "", style: d.trackStyle || "Standard", col: hex(d.trackColor, hex("debb7b")), pcol,
        img: d.decorationImage || "", str: String(d.decText || "").replace(/<[^>]*>/g, ""),
        pos: v2(d.position, [0, 0]), rel: d.relativeTo || "Tile", floor: clamp(d.floor | 0, 0, n - 1), pivot: v2(d.pivotOffset, [0, 0]), rot: Number(d.rotation) || 0,
        sc: v2(d.scale, [100, 100]), color: hex(d.color, hex("ffffff")), depth: Number(d.depth ?? -1),
        op: isFloor ? Number(d.trackOpacity ?? 100) / 100 : isPlanet ? 1 : Number(d.opacity ?? 100) / 100,
        parallax: pr[0] || pr[1] ? pr : null, parOff: v2(d.parallaxOffset, [0, 0]), tags: String(d.tag || "").split(/\s+/).filter(Boolean),
        visible: d.visible === undefined ? true : bool(d.visible, true),
      });
    }
    const maskShapes = {};
    decos.forEach((d, i) => { if (d.maskType === "Mask") d.tags.forEach((t) => (maskShapes[t] = maskShapes[t] || []).push(i)); });
    const tagMap = {};
    decos.forEach((d, i) => d.tags.forEach((t) => (tagMap[t] = tagMap[t] || []).push(i)));
    for (const it of items) {
      const ev = it.ev;
      if (ev.eventType !== "MoveDecorations" && ev.eventType !== "SetObject" && ev.eventType !== "SetText") continue;
      const idx = [...new Set(String(ev.tag || "").split(/\s+/).flatMap((t) => tagMap[t] || []))];
      if (idx.length) timed.push({ t: it.t, dur: evDur(ev), kind: ev.eventType === "SetObject" ? "setobj" : ev.eventType === "SetText" ? "settext" : "decmove", ev, idx, ease: easeFn(ev.ease) });
    }
    timed.sort(byT);
    const hasDepthEv = items.some((it) => it.ev.eventType === "MoveDecorations" && typeof it.ev.depth === "number");
    const decBack = decos.map((_, i) => i).filter((i) => decos[i].depth > 0).sort((a, b) => decos[b].depth - decos[a].depth);
    const decFront = decos.map((_, i) => i).filter((i) => decos[i].depth <= 0).sort((a, b) => decos[b].depth - decos[a].depth);

    // 트랙 등장/퇴장
    const nn = (v) => (v && v !== "None" ? v : null);
    const animBase = { appear: nn(S.trackAnimation), disappear: nn(S.trackDisappearAnimation), ahead: Number(S.beatsAhead ?? 3), behind: Number(S.beatsBehind ?? 4) };
    let ast = animBase;
    const animEv = items.filter((it) => it.ev.eventType === "AnimateTrack").map((it) => {
      const e = it.ev;
      ast = { appear: e.trackAnimation !== undefined ? nn(e.trackAnimation) : ast.appear, disappear: e.trackDisappearAnimation !== undefined ? nn(e.trackDisappearAnimation) : ast.disappear, ahead: Number(e.beatsAhead ?? ast.ahead), behind: Number(e.beatsBehind ?? ast.behind) };
      return { t: it.t, state: ast };
    });
    const pScale = items.filter((it) => it.ev.eventType === "ScalePlanets").map((it) => ({ t: it.t, v: Number(it.ev.scale ?? 100) })).sort(byT);
    const rScale = items.filter((it) => it.ev.eventType === "ScaleRadius").map((it) => ({ t: it.t, v: Number(it.ev.scale ?? 100) })).sort(byT);

    // 요약
    const bpms = []; for (let i = 0; i < n - 1; i++) bpms.push(bpmAt[i]);
    const unsupported = {}, supported = {};
    for (const k of Object.keys(typeCount)) {
      if (SUPPORTED.has(k)) supported[k] = typeCount[k];
      else if (!HARMLESS.has(k)) unsupported[k] = typeCount[k];
    }
    // 파티클 이미터(AddParticle) — 근사 구현
    const emitters = [];
    for (const d of (Array.isArray(m.decorations) ? m.decorations : []).concat(actions)) {
      if (d.eventType !== "AddParticle") continue;
      const pr2 = (v, dd) => (Array.isArray(v) ? [Number(v[0]), Number(v[1])] : dd);
      const col = (d.color && d.color.color1) ? hex(d.color.color1, hex("ffffff")) : hex("ffffff");
      const gr = d.colorOverLifetime && d.colorOverLifetime.gradient1 && Array.isArray(d.colorOverLifetime.gradient1.alphaKeys) ? d.colorOverLifetime.gradient1.alphaKeys.map((k) => ({ t: Number(k.time), a: Number(k.alpha) })).sort((a, b) => a.t - b.t) : null;
      const vel = Array.isArray(d.velocity) && Array.isArray(d.velocity[0]) ? d.velocity : [[0, 0], [0, 0]];
      emitters.push({
        tags: String(d.tag || "").split(/\s+/).filter(Boolean), img: d.decorationImage || "", col, grad: gr,
        life: pr2(d.particleLifetime, [1, 1]), size: pr2(d.particleSize, [100, 100]), scale: pr2(d.scale, [100, 100]),
        rate: pr2(d.emissionRate, [10, 10]), speed: Number(d.simulationSpeed ?? 100) / 100, vel, pos: pr2(d.position, [0, 0]),
        rel: d.relativeTo || "Camera", depth: Number(d.depth ?? 0), lockScale: bool(d.lockScale), lockRot: bool(d.lockRotation), floor: d.floor | 0,
        max: Number(d.maxParticles) || 1000, auto: bool(d.autoPlay), id: emitters.length + 1,
      });
    }
    const decoCount = 0;

    const out = {
      S, n, X, Y, SHX, SHY, eff, mid, aIn, aOut, T, bpmAt, cw, delta, ticon, waitT, rotT, byFloor,
      col1, col2, colMode, tstyle, base, timed, cams, initCam, flashes, shakes,
      emitters, partEv, partBurst, defText, fxSegs, tileSegs, scrollSegs, mirrorSegs, filtEv, filtStates, bloomEv, bloomStates, bgEv, bgStates, bgBase, decos, decBack, decFront, hasDepthEv, maskShapes, animBase, animEv, pScale, rScale,
      pre: (Number(S.countdownTicks ?? 4) || 0) * (60 / (Number(S.bpm) > 0 ? Number(S.bpm) : bpmAt[0])),
      end: T[n - 1] + 2 * (60 / bpmAt[n - 1]),
      info: { images: [...new Set(decos.map((d) => d.img).concat(bgBase.img, bgStates.map((b) => b.img)).filter(Boolean))], tiles: n, bpmMin: Math.min(...bpms), bpmMax: Math.max(...bpms), supported, unsupported, decoCount, unsupportedFilters: [...unsupportedFilters], duration: T[n - 1] },
    };
    computeCamSnaps(out);
    return out;
  }

  /* ---------- 상태 엔진 (MoveTrack / RecolorTrack) ---------- */
  class Engine {
    constructor(L) { this.L = L; this.reset(); }
    reset() {
      const b = this.L.base, n = this.L.n;
      this.dx = Float32Array.from(b.dx); this.dy = Float32Array.from(b.dy); this.rot = Float32Array.from(b.rot);
      this.sx = Float32Array.from(b.sx); this.sy = Float32Array.from(b.sy); this.op = Float32Array.from(b.op);
      this.c1 = this.L.col1.slice(); this.c2 = this.L.col2.slice(); this.cm = this.L.colMode.slice();
      this.dpx = new Float32Array(this.L.decos.length); this.dpy = new Float32Array(this.L.decos.length); this.drot = new Float32Array(this.L.decos.length);
      this.dsx = Float32Array.from(this.L.decos, (d) => d.sc[0] / 100); this.dsy = Float32Array.from(this.L.decos, (d) => d.sc[1] / 100); this.dop = Float32Array.from(this.L.decos, (d) => d.op);
      this.dvis = Uint8Array.from(this.L.decos, (d) => (d.visible ? 1 : 0));
      const nd = this.L.decos.length;
      this.dpvx = Float32Array.from(this.L.decos, (d) => d.pivot[0]); this.dpvy = Float32Array.from(this.L.decos, (d) => d.pivot[1]);
      this.dparx = Float32Array.from(this.L.decos, (d) => (d.parallax ? d.parallax[0] : 0)); this.dpary = Float32Array.from(this.L.decos, (d) => (d.parallax ? d.parallax[1] : 0));
      this.dpox = Float32Array.from(this.L.decos, (d) => d.parOff[0]); this.dpoy = Float32Array.from(this.L.decos, (d) => d.parOff[1]);
      this.ddepth = Float32Array.from(this.L.decos, (d) => d.depth); this.drel = this.L.decos.map((d) => d.rel); this.dicon = this.L.decos.map((d) => d.icon); this.depthVer = 0; this.dtext = this.L.decos.map((d) => d.str); this.dimg = this.L.decos.map((d) => d.img); this.dtint = this.L.decos.map((d) => ({ ...d.color }));
      this.dstyle = this.L.decos.map((d) => d.style); this.dcol = this.L.decos.map((d) => d.col); this.dpcol = this.L.decos.map((d) => d.pcol);
      this.ptr = 0; this.active = []; this.last = -Infinity; this.n = n;
    }
    // 새 트윈이 같은 장식의 같은 속성을 건드리면 진행 중이던 이전 트윈은 그 속성에서 중단 (나중 이벤트가 이김)
    supersede(tw) {
      if (!tw.idx || !tw.idx.length) return;
      const mine = new Set(tw.idx), arrs = new Set(tw.props.map((p) => p.arr)), carrs = new Set((tw.cprops || []).map((p) => p.arr));
      for (const o of this.active) {
        if (o === tw || !o.idx) continue;
        let hit = false; for (const i of o.idx) if (mine.has(i)) { hit = true; break; }
        if (!hit) continue;
        o.props = o.props.filter((p) => !arrs.has(p.arr));
        if (o.cprops) o.cprops = o.cprops.filter((p) => !carrs.has(p.arr));
      }
    }
    start(it) {
      if (it.kind === "recolor") {
        const e = it.ev;
        for (let i = it.a; i <= it.b; i++) {
          if (e.trackColor) this.c1[i] = hex(e.trackColor, this.c1[i]);
          if (e.secondaryTrackColor) this.c2[i] = hex(e.secondaryTrackColor, this.c2[i]);
          if (e.trackColorType) this.cm[i] = e.trackColorType;
        }
        return;
      }
      if (it.kind === "settext") { if (typeof it.ev.decText === "string") for (const i of it.idx) this.dtext[i] = it.ev.decText.replace(/<[^>]*>/g, ""); return; }
      if (it.kind === "setobj") {
        const e = it.ev, tw = { t0: it.t, dur: it.dur, idx: it.idx, ease: it.ease, props: [], cprops: [] };
        const addC = (arr, hexv) => { const c = hex(hexv, null); if (c) tw.cprops.push({ arr, target: c, s: it.idx.map((i) => arr[i]) }); };
        for (const i of it.idx) { if (e.trackStyle) this.dstyle[i] = e.trackStyle; if (e.trackIcon) this.dicon[i] = e.trackIcon; }
        if (e.trackColor) addC(this.dcol, e.trackColor);
        if (e.planetColor) addC(this.dpcol, e.planetColor);
        if (typeof e.trackOpacity === "number") tw.props.push({ arr: this.dop, target: e.trackOpacity / 100, s: Float32Array.from(it.idx, (i) => this.dop[i]) });
        if (tw.props.length || tw.cprops.length) { this.supersede(tw); this.active.push(tw); }
        return;
      }
      if (it.kind === "decmove") {
        const e = it.ev;
        if (typeof e.visible === "boolean") for (const i of it.idx) this.dvis[i] = e.visible ? 1 : 0;
        if (typeof e.relativeTo === "string") for (const i of it.idx) this.drel[i] = e.relativeTo;
        if (typeof e.decorationImage === "string" && e.decorationImage) for (const i of it.idx) if (!L_isText(this.L.decos[i])) this.dimg[i] = e.decorationImage; // 이미지 교체
        if (typeof e.depth === "number") { for (const i of it.idx) this.ddepth[i] = e.depth; this.depthVer++; }
        const tw = { t0: it.t, dur: it.dur, idx: it.idx, ease: it.ease, props: [], cprops: [] };
        if (e.color) { const c = hex(e.color, null); if (c) tw.cprops.push({ arr: this.dtint, target: { r: c.r, g: c.g, b: c.b, a: c.a }, s: it.idx.map((i) => this.dtint[i]) }); }
        const addD = (arr, target) => { if (typeof target === "number" && !Number.isNaN(target)) tw.props.push({ arr, target, s: Float32Array.from(it.idx, (i) => arr[i]) }); };
        const two = (v, a1, a2, div = 1) => { if (Array.isArray(v)) { addD(a1, typeof v[0] === "number" ? v[0] / div : null); addD(a2, typeof v[1] === "number" ? v[1] / div : null); } };
        two(e.positionOffset, this.dpx, this.dpy);
        addD(this.drot, e.rotationOffset);               // 회전은 절대값 (원래 각도 기준)
        if (Array.isArray(e.scale)) two(e.scale, this.dsx, this.dsy, 100); else if (typeof e.scale === "number") { addD(this.dsx, e.scale / 100); addD(this.dsy, e.scale / 100); }
        if (typeof e.opacity === "number") addD(this.dop, e.opacity / 100);
        two(e.pivotOffset, this.dpvx, this.dpvy);
        two(e.parallax, this.dparx, this.dpary);
        two(e.parallaxOffset, this.dpox, this.dpoy);
        if (tw.props.length || tw.cprops.length) { this.supersede(tw); this.active.push(tw); }
        return;
      }
      const e = it.ev, a = Math.min(it.a, it.b), b = Math.max(it.a, it.b), cnt = b - a + 1;
      const tw = { t0: it.t, dur: it.dur, a, b, ease: it.ease, props: [] };
      const add = (arr, target, s) => { if (target !== null && target !== undefined && !Number.isNaN(target)) tw.props.push({ arr, target, s: Float32Array.from(arr.subarray(a, b + 1)) }); };
      const po = e.positionOffset;
      if (Array.isArray(po)) { add(this.dx, typeof po[0] === "number" ? po[0] : null); add(this.dy, typeof po[1] === "number" ? po[1] : null); }
      if (typeof e.rotationOffset === "number") add(this.rot, e.rotationOffset);
      if (typeof e.scale === "number") { add(this.sx, e.scale / 100); add(this.sy, e.scale / 100); }
      else if (Array.isArray(e.scale)) { add(this.sx, typeof e.scale[0] === "number" ? e.scale[0] / 100 : null); add(this.sy, typeof e.scale[1] === "number" ? e.scale[1] / 100 : null); }
      if (typeof e.opacity === "number") add(this.op, e.opacity / 100);
      if (cnt > 0 && tw.props.length) this.active.push(tw);
    }
    applyActive(t) {
      // 오래된 트윈부터 적용해서 같은 값을 만지면 나중 이벤트가 이기도록 한다
      let w = 0;
      for (let q = 0; q < this.active.length; q++) {
        const tw = this.active[q];
        const p = tw.dur > 0 ? clamp((t - tw.t0) / tw.dur, 0, 1) : 1, e = tw.ease(p);
        if (tw.idx) {
          for (const pr of tw.props) for (let k = 0; k < tw.idx.length; k++) pr.arr[tw.idx[k]] = pr.s[k] + (pr.target - pr.s[k]) * e;
          if (tw.cprops) for (const pr of tw.cprops) for (let k = 0; k < tw.idx.length; k++) { const a0 = pr.s[k], b0 = pr.target; pr.arr[tw.idx[k]] = { r: lerp(a0.r, b0.r, e), g: lerp(a0.g, b0.g, e), b: lerp(a0.b, b0.b, e), a: lerp(a0.a, b0.a, e) }; }
        } else for (const pr of tw.props) for (let i = tw.a; i <= tw.b; i++) pr.arr[i] = pr.s[i - tw.a] + (pr.target - pr.s[i - tw.a]) * e;
        if (p < 1) this.active[w++] = tw;
      }
      this.active.length = w;
    }
    advance(t) {
      if (t < this.last - 1e-6) { this.seek(t); return; }
      const list = this.L.timed;
      while (this.ptr < list.length && list[this.ptr].t <= t) {
        const it = list[this.ptr++];
        this.applyActive(it.t); this.start(it); this.applyActive(it.t);   // 같은 시각의 이벤트가 서로의 결과를 이어받도록 즉시 반영
      }
      this.applyActive(t);
      this.last = t;
    }
    seek(t) {
      this.reset();
      const span = t - Math.min(0, this.L.timed.length ? this.L.timed[0].t : 0);
      const step = span > 120 ? 0.25 : span > 30 ? 0.15 : 0.1;
      const first = this.L.timed.length ? this.L.timed[0].t : t;
      for (let x = first; x < t; x += step) this.advance(x);
      this.advance(t);
    }
  }

  /* ---------- 유틸: 이진 탐색 ---------- */
  function lastLE(arr, key, get = (v) => v) {
    let lo = 0, hi = arr.length - 1, r = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (get(arr[mid]) <= key) { r = mid; lo = mid + 1; } else hi = mid - 1; }
    return r;
  }
  function tileIndexAt(L, t) {
    if (t <= 0) return 0;
    const T = L.T; let lo = 0, hi = L.n - 1, r = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (T[mid] <= t) { r = mid; lo = mid + 1; } else hi = mid - 1; }
    return r;
  }

  /* ---------- 상태 ---------- */
  const cv = $("#cv"), mainCtx = cv.getContext("2d");
  let ctx = mainCtx;
  const small = document.createElement("canvas"), sctx = small.getContext("2d");
  let viewScale = 1, infoArgs = null, L = null, eng = null, T = 0, playing = false, rate = 1, offsetMs = 0, hitOn = false, audio = null, audioUrl = null, lastTs = 0, lastIdx = 0;
  let shLast = 0, shPx = 0, shPy = 0, pitch = 1, lastFilter = "", ac = null, vol = 0.6;
  const RED = "#ff4d4d", BLUE = "#4d8dff";

  /* ---------- 카메라 ---------- */
  // 플레이어 추적: 타일 중심들을 시간에 따라 부드러운 곡선(Catmull-Rom)으로 잇는다
  function followAt(Lv, t) {
    const n = Lv.n, i = tileIndexAt(Lv, t);
    if (i >= n - 1) return [Lv.X[n - 1], Lv.Y[n - 1]];
    const span = Lv.T[i + 1] - Lv.T[i];
    const u = t < 0 ? 0 : span > 0 ? clamp((t - Lv.T[i]) / span, 0, 1) : 1;
    const g = (j) => { j = clamp(j, 0, n - 1); return [Lv.X[j], Lv.Y[j]]; };
    const p0 = g(i - 1), p1 = g(i), p2 = g(i + 1), p3 = g(i + 2);
    if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) > 6 || Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 6 || Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) > 6) return [lerp(p1[0], p2[0], u), lerp(p1[1], p2[1], u)];
    const cr = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
    return [cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1])];
  }
  function baseOf(Lv, st, fol) {
    if (st.rel === "Global") return [0, 0];
    if (st.rel === "Tile") return [Lv.X[st.tile], Lv.Y[st.tile]];
    return fol;
  }
  // k 번째 카메라 이벤트까지 적용된 시각 t 의 카메라 (k<0 이면 초기값)
  function camEval(Lv, t, k) {
    const fol = followAt(Lv, t);
    if (k < 0) { const b = baseOf(Lv, Lv.initCam, fol); return { x: b[0] + Lv.initCam.pos[0], y: b[1] + Lv.initCam.pos[1], rot: Lv.initCam.rot, zoom: Lv.initCam.zoom }; }
    const c = Lv.cams[k];
    const p = c.dur > 0 ? clamp((t - c.t) / c.dur, 0, 1) : 1, e = c.ease(p);
    const b = baseOf(Lv, c.to, fol);
    return { x: b[0] + lerp(c.snapOff[0], c.to.pos[0], e), y: b[1] + lerp(c.snapOff[1], c.to.pos[1], e), rot: lerp(c.snap.rot, c.to.rot, e), zoom: lerp(c.snap.zoom, c.to.zoom, e) };
  }
  // 각 이벤트 시작 순간의 실제 카메라를 저장 -> 이벤트가 겹쳐도 값이 튀지 않는다
  function computeCamSnaps(Lv) {
    for (let k = 0; k < Lv.cams.length; k++) {
      const c = Lv.cams[k];
      c.snap = camEval(Lv, c.t, k - 1);
      const b = baseOf(Lv, c.to, followAt(Lv, c.t));
      c.snapOff = [c.snap.x - b[0], c.snap.y - b[1]];
    }
  }
  const follow = (t) => followAt(L, t);
  function camAt(t) { return camEval(L, t, lastLE(L.cams, t, (c) => c.t)); }

  /* ---------- 그리기 ---------- */
  let shakeMul = 1, glitchMul = 1, objMul = 1;
  const GL_KINDS = new Set(["glitch", "aberr", "noise", "vhs", "pixel", "barsH", "barsV", "wave"]);
  let rs = 1, emaMs = 8, rsCool = 0; // 렌더 해상도 배율(자동 조절)
  function resize() {
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1) * rs;
    const w = Math.max(2, Math.round(r.width * dpr)), h = Math.max(2, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; small.width = Math.max(2, w >> 3); small.height = Math.max(2, h >> 3); }
  }
  function overlayFlash(plane, t, W, H) {
    const list = L.flashes; if (!list.length) return;
    const k = lastLE(list, t, (f) => f.t);
    for (let i = k; i >= 0 && i > k - 40; i--) {
      const f = list[i], e = f.ev;
      if (t > f.t + f.dur + 0.001) continue;
      if ((e.plane || "Background") !== plane) continue;
      const p = f.dur > 0 ? clamp((t - f.t) / f.dur, 0, 1) : 1, q = f.ease(p);
      const c0 = hex(e.startColor, hex("ffffff")), c1 = hex(e.endColor, hex("ffffff"));
      const o = lerp(Number(e.startOpacity ?? 100), Number(e.endOpacity ?? 0), q) / 100;
      if (o <= 0.001) continue;
      ctx.globalAlpha = clamp(o, 0, 1); ctx.fillStyle = css(mix(c0, c1, q)); ctx.fillRect(0, 0, W, H);
    }
    ctx.globalAlpha = 1;
  }
  function tileLook(i, t, an) {
    // 등장/퇴장 애니메이션 -> [alpha, scale]
    let al = 1, sc = 1;
    if (an.appear) {
      const bt = 60 / L.bpmAt[i], aT = Math.max(0.05, an.ahead * bt);
      const a = clamp((t - (L.T[i] - aT)) / (aT * 0.45), 0, 1);
      if (a <= 0) return null;
      al *= a; if (an.appear !== "Fade") sc *= 0.4 + 0.6 * a;
    }
    if (an.disappear) {
      const bt = 60 / L.bpmAt[i], bT = Math.max(0.05, an.behind * bt);
      const d = clamp((t - (L.T[i] + bT)) / (bT * 0.45), 0, 1);
      if (d >= 1) return null;
      al *= 1 - d; if (an.disappear !== "Fade") sc *= 1 - 0.6 * d;
    }
    return [al, sc];
  }
  function drawTile(i, al, sc, mode, color) {
    const x = L.X[i] + eng.dx[i], y = L.Y[i] + eng.dy[i];
    const h = 0.5 - 0.018;
    const ai = L.aIn[i] * D2R, ao = L.aOut[i] * D2R;
    const hasIn = i > 0, hasOut = i < L.n - 1;
    const px = hasIn ? Math.cos(ai) * h : -Math.cos(ao) * h, py = hasIn ? Math.sin(ai) * h : -Math.sin(ao) * h;
    const qx = hasOut ? Math.cos(ao) * h : -Math.cos(ai) * h, qy = hasOut ? Math.sin(ao) * h : -Math.sin(ai) * h;
    const ro = eng.rot[i], sx = eng.sx[i] * sc, sy = eng.sy[i] * sc;
    ctx.save();
    ctx.translate(x, y);
    if (ro) ctx.rotate(ro * D2R);
    if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(0, 0); ctx.lineTo(qx, qy);
    ctx.globalAlpha = al;
    if (L.mid[i]) {
      // 미드스핀: 오각형 홈 플레이트 (이전 타일 반대쪽으로 뾰족)
      ctx.rotate(Math.atan2(-py, -px));
      // 미드스핀 각: 들어온 방향과 미드스핀 다음 타일이 나가는 방향 사이
      const nx = i + 1 < L.n - 1 ? L.eff[i + 1] : L.aIn[i];
      const turn = Math.abs(((L.aIn[i] - nx) % 360 + 540) % 360 - 180);
      if (turn <= 1) drawCapsule(L.tstyle[i], color); else drawHomePlate(L.tstyle[i], color);
      ctx.restore(); return;
    }
    const style = L.tstyle[i];
    // 꺾임 모양: 안쪽 각이 90° 이상이면 각지게, 그보다 뾰족하면 둥글게
    { let d = Math.abs(((L.aIn[i] - L.aOut[i]) % 360 + 540) % 360 - 180); // 두 팔 사이 각(0~180)
      d = hasIn && hasOut ? d : 180; ctx.lineJoin = d >= 89.5 ? "miter" : "round"; ctx.miterLimit = 4; ctx.lineCap = "butt"; }
    // 타일끼리 구분되도록: 어두운 테두리 -> 본체 -> 안쪽 하이라이트
    if (style !== "Minimal") { ctx.lineWidth = 0.7; ctx.strokeStyle = "rgba(0,0,0,.65)"; ctx.stroke(); }
    if (style === "Basic" || style === "Minimal") {
      ctx.lineWidth = 0.6; ctx.strokeStyle = css(color); ctx.stroke();
    } else if (style === "Neon" || style === "NeonLight") {
      ctx.lineWidth = 0.9; ctx.strokeStyle = css(color); ctx.stroke();
      ctx.lineWidth = 0.7; ctx.strokeStyle = "rgba(8,4,16,.92)"; ctx.stroke();
    } else {
      ctx.lineWidth = 0.66; ctx.strokeStyle = css(mix(color, { r: 255, g: 255, b: 255 }, 0.4), 0.95); ctx.stroke();
      ctx.lineWidth = 0.6; ctx.strokeStyle = css(color); ctx.stroke();
      ctx.lineWidth = 0.34; ctx.strokeStyle = css(mix(color, { r: 255, g: 255, b: 255 }, 0.14)); ctx.stroke();
    }
    const ic = L.ticon[i];
    if (ic && mode !== "ghost") { // 타일 위 아이콘: 회전방향(내각 스핀=빨강 / 외각 스핀=파랑), 속도 변화(빨라짐=빨강 »)
      const inner = L.delta[i] <= 180 + 1e-6, col2 = inner ? "#e5352f" : "#2f78ff";
      ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.scale(1.45, 1.45);
      if (ic === 1) {
        const sgn = L.cw[i] ? -1 : 1, TH = Math.PI * 2.6; // y축이 위쪽이므로 시계=각도 감소
        ctx.beginPath();
        for (let a = 0; a <= TH; a += 0.12) { const r = 0.02 + 0.2 * (a / TH), ang = sgn * a; const px2 = Math.cos(ang) * r, py2 = Math.sin(ang) * r; if (a === 0) ctx.moveTo(px2, py2); else ctx.lineTo(px2, py2); }
        ctx.lineWidth = 0.085; ctx.strokeStyle = "rgba(20,8,30,.75)"; ctx.stroke();
        ctx.lineWidth = 0.05; ctx.strokeStyle = "#9a45c4"; ctx.stroke();
        const ea = sgn * TH, er = 0.22, ex = Math.cos(ea) * er, ey = Math.sin(ea) * er, tx = -Math.sin(ea) * sgn, ty = Math.cos(ea) * sgn; // 접선 방향
        ctx.beginPath(); ctx.moveTo(ex + tx * 0.11, ey + ty * 0.11); ctx.lineTo(ex - ty * 0.09, ey + tx * 0.09); ctx.lineTo(ex + ty * 0.09, ey - tx * 0.09); ctx.closePath();
        ctx.fillStyle = col2; ctx.strokeStyle = "rgba(20,8,30,.8)"; ctx.lineWidth = 0.03; ctx.stroke(); ctx.fill();
      } else {
        const col3 = ic === 2 ? "#e5352f" : "#2f78ff", dir = ic === 2 ? 1 : -1;
        ctx.lineWidth = 0.06; ctx.strokeStyle = col3;
        for (const off of [-0.07, 0.07]) { ctx.beginPath(); ctx.moveTo(off - dir * 0.06, 0.1); ctx.lineTo(off + dir * 0.06, 0); ctx.lineTo(off - dir * 0.06, -0.1); ctx.stroke(); }
      }
    }
    ctx.restore();
  }
  function tileColor(i) {
    const m = eng.cm[i];
    if (m === "Stripes") return i % 2 === 0 ? eng.c1[i] : eng.c2[i];
    if (m === "Rainbow") { const h = (i * 7) % 360; return hex(hslHex(h), eng.c1[i]); }
    return eng.c1[i];
  }
  function hslHex(h) {
    const f = (n) => { const k = (n + h / 30) % 12; const v = 0.5 - 0.25 * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(v * 255).toString(16).padStart(2, "0"); };
    return f(0) + f(8) + f(4);
  }

  /* ---------- 에셋(이미지) ---------- */
  const assets = new Map(), imgCache = new Map();
  const normKey = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();
  function addAsset(file) {
    const rel = normKey(file.webkitRelativePath || file.name), base = rel.split("/").pop();
    const parts = rel.split("/"); for (let i = 0; i < parts.length; i++) assets.set(parts.slice(i).join("/"), file);
    assets.set(base, assets.get(base) || file);
    for (const k of [...imgCache.keys()]) if (!imgCache.get(k).ok) imgCache.delete(k);
  }
  function assetImg(name) {
    if (!name) return null;
    const key = normKey(name);
    let c = imgCache.get(key);
    if (c) return c.ok ? c.img : null;
    const f = assets.get(key) || assets.get(key.split("/").pop());
    if (!f) return null;
    const img = new Image(); c = { img, ok: false };
    img.onload = () => { c.ok = true; };
    img.onerror = () => { c.err = true; };
    img.src = URL.createObjectURL(f);
    imgCache.set(key, c);
    return null;
  }
  function drawBgImage(bg, cam, W, H, ppt) {
    const img = assetImg(bg.img); if (!img) return;
    ctx.save(); ctx.globalAlpha = bg.imgColor.a;
    const px = bg.parallax[0] / 100, py = bg.parallax[1] / 100;
    const ox = -cam.x * ppt * (1 - px) * 0.0 + 0, oy = 0;
    if (bg.mode === "Tiled" || bg.loop) {
      const w = img.width * (ppt / 100), h = img.height * (ppt / 100);
      if (w > 4 && h > 4) {
        const sx = mod(-(cam.x * ppt * (1 - px)) + W / 2 - w / 2, w) - w, sy = mod((cam.y * ppt * (1 - py)) + H / 2 - h / 2, h) - h;
        for (let x = sx; x < W; x += w) for (let y = sy; y < H; y += h) ctx.drawImage(img, x, y, w, h);
      }
    } else if (bg.mode === "Unscaled") {
      const w = img.width * (ppt / 100), h = img.height * (ppt / 100);
      ctx.drawImage(img, W / 2 - w / 2 + ox, H / 2 - h / 2 + oy, w, h);
    } else {
      const k = Math.max(W / img.width, H / img.height), w = img.width * k, h = img.height * k;
      ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
    }
    ctx.restore();
  }
  // 미드스핀: 오각형 홈 플레이트 (뒷면 평평, 앞이 뾰족). 로컬 +x 방향이 뾰족한 쪽
  function homePlatePath() {
    ctx.beginPath(); ctx.moveTo(-0.46, -0.4); ctx.lineTo(0.06, -0.4); ctx.lineTo(0.46, 0); ctx.lineTo(0.06, 0.4); ctx.lineTo(-0.46, 0.4); ctx.closePath();
  }
  // 각이 1° 이하인 미드스핀: 한쪽 끝이 둥근 직선 타일. 로컬 +x 가 둥근 쪽
  function drawCapsule(style, color) {
    const white = { r: 255, g: 255, b: 255 };
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.beginPath(); ctx.moveTo(-0.5, 0); ctx.lineTo(0.2, 0);
    ctx.lineWidth = 0.7; ctx.strokeStyle = "rgba(0,0,0,.65)"; ctx.stroke();
    ctx.lineWidth = 0.6; ctx.strokeStyle = css(color); ctx.stroke();
    ctx.lineWidth = 0.3; ctx.strokeStyle = css(mix(color, white, 0.3), 0.55); ctx.stroke();
    ctx.lineCap = "butt";
  }
  function drawHomePlate(style, color) {
    const white = { r: 255, g: 255, b: 255 };
    ctx.lineJoin = "round";
    homePlatePath(); ctx.lineWidth = 0.1; ctx.strokeStyle = "rgba(0,0,0,.65)"; ctx.stroke();
    ctx.fillStyle = css(color); ctx.fill();
    if (style === "Neon" || style === "NeonLight") { ctx.lineWidth = 0.06; ctx.strokeStyle = css(mix(color, white, 0.6)); ctx.stroke(); }
    else { ctx.lineWidth = 0.05; ctx.strokeStyle = css(mix(color, white, 0.4), 0.9); ctx.stroke(); }
  }
  function strokeShape(px, py, qx, qy, style, color, mid, flat) {
    if (mid) { if (flat) drawCapsule(style, color); else drawHomePlate(style, color); return; }
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(0, 0); ctx.lineTo(qx, qy);
    const white = { r: 255, g: 255, b: 255 };
    if (style === "Basic" || style === "Minimal") { ctx.lineWidth = 0.8; ctx.strokeStyle = css(color); ctx.stroke(); }
    else if (style === "Neon" || style === "NeonLight") {
      ctx.lineWidth = 0.9; ctx.strokeStyle = css(color); ctx.stroke();
      ctx.lineWidth = 0.7; ctx.strokeStyle = style === "NeonLight" ? "rgba(255,255,255,.9)" : "rgba(8,4,16,.92)"; ctx.stroke();
    } else {
      ctx.lineWidth = 0.9; ctx.strokeStyle = css(mix(color, white, 0.45), 0.9); ctx.stroke();
      ctx.lineWidth = 0.74; ctx.strokeStyle = css(color); ctx.stroke();
    }
    if (mid) { ctx.fillStyle = "rgba(255,255,255,.85)"; ctx.beginPath(); ctx.moveTo(0, 0.16); ctx.lineTo(0.16, 0); ctx.lineTo(0, -0.16); ctx.lineTo(-0.16, 0); ctx.closePath(); ctx.fill(); }
  }
  function drawPlanetAt(x, y, c, k, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, 0.42 * k);
    const base = `rgba(${c.r | 0},${c.g | 0},${c.b | 0},`;
    g.addColorStop(0, base + (0.66 * alpha).toFixed(3) + ")"); g.addColorStop(1, base + "0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 0.42 * k, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = base + alpha.toFixed(3) + ")"; ctx.strokeStyle = `rgba(255,255,255,${(0.9 * alpha).toFixed(3)})`; ctx.lineWidth = 0.045 * k;
    ctx.beginPath(); ctx.arc(x, y, 0.17 * k, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  const ICONS = { Rabbit: "»", DoubleRabbit: "»»", Snail: "«", DoubleSnail: "««", Swirl: "↻", Portal: "◎", Checkpoint: "⚑", MultiPlanetTwoPlanets: "2", MultiPlanetThreePlanets: "3", MultiPlanetThreeMore: "3+" };
  let depthCache = null;
  function decLists() {
    if (!L.hasDepthEv) return [L.decBack, L.decFront];
    if (depthCache && depthCache.v === eng.depthVer && depthCache.e === eng) return depthCache.l;
    const ids = L.decos.map((_, i) => i).sort((a, b) => eng.ddepth[b] - eng.ddepth[a]);
    depthCache = { v: eng.depthVer, e: eng, l: [ids.filter((i) => eng.ddepth[i] > 0), ids.filter((i) => eng.ddepth[i] <= 0)] };
    return depthCache.l;
  }
  // 색 곱하기(틴트) 캐시
  const tintCache = new Map();
  function tinted(img, key, c0) {
    const c = { r: (c0.r >> 3) << 3, g: (c0.g >> 3) << 3, b: (c0.b >> 3) << 3 }; // 색을 8단계로 묶어 캐시가 무한히 늘지 않게
    const k = key + "|" + (c.r | 0) + "," + (c.g | 0) + "," + (c.b | 0);
    let t = tintCache.get(k);
    if (t) return t;
    const w = Math.min(img.width, 2048), h = Math.min(img.height, 2048);
    t = document.createElement("canvas"); t.width = w; t.height = h;
    const x = t.getContext("2d");
    x.drawImage(img, 0, 0, w, h);
    x.globalCompositeOperation = "multiply"; x.fillStyle = `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`; x.fillRect(0, 0, w, h);
    x.globalCompositeOperation = "destination-in"; x.drawImage(img, 0, 0, w, h);
    tintCache.set(k, t);
    if (tintCache.size > 400) tintCache.delete(tintCache.keys().next().value);
    return t;
  }
  const BLEND = { Screen: "screen", Multiply: "multiply", Overlay: "overlay", Difference: "difference", Darken: "darken", Lighten: "lighten", Exclusion: "exclusion", ColorDodge: "color-dodge", Add: "lighter" };
  let layerA = null, layerB = null;
  function layers() {
    if (!layerA) { layerA = document.createElement("canvas"); layerB = document.createElement("canvas"); }
    if (layerA.width !== cv.width || layerA.height !== cv.height) { layerA.width = layerB.width = cv.width; layerA.height = layerB.height = cv.height; }
    return [layerA, layerB];
  }
  const CAM_FIX = VIEW_TILES / 10; // 보이는 세로 타일 수 : 원본 10
  function decoPlace(di, cam) {
    const d = L.decos[di], rel = eng.drel[di];
    // 화면 고정(카메라 기준) 요소는 원본 게임의 화면 구성(줌 100 에서 세로 10칸)에 맞춰 보정한다.
    // 타일 쪽은 보기 좋게 세로 7칸 기준으로 그리므로 그 비율(CAM_FIX)만큼 줄여서 같은 화면 위치·크기가 되게 함.
    const camRel = rel === "Camera" || rel === "CameraAspect";
    const k = d.lockScale ? (cam.zoom / 100) * (camRel ? CAM_FIX : 1) : 1;
    let bx, by;
    if (camRel) {
      const kp = d.lockScale ? k : CAM_FIX; // 위치 배율
      const px = (d.pos[0] + eng.dpx[di]) * kp, py = (d.pos[1] + eng.dpy[di]) * kp, R = cam.rot * D2R, cs = Math.cos(R), sn = Math.sin(R);
      bx = cam.x + px * cs - py * sn; by = cam.y + px * sn + py * cs;
    } else {
      if (rel === "Global") { bx = d.pos[0]; by = d.pos[1]; } else { bx = L.X[d.floor] + d.pos[0]; by = L.Y[d.floor] + d.pos[1]; }
      bx += eng.dpx[di]; by += eng.dpy[di];
    }
    const pax = eng.dparx[di], pay = eng.dpary[di];
    if (pax || pay) { bx += (pax / 100) * (cam.x - eng.dpox[di]); by += (pay / 100) * (cam.y - eng.dpoy[di]); }
    return [bx, by, k];
  }
  // 한 장식을 현재 ctx 에 그린다 (마스크 레이어에도 재사용)
  function drawDecoOne(di, cam, vis, ignoreMask) {
    const d = L.decos[di];
    if (!eng.dvis[di]) return;
    const op = eng.dop[di];
    const alpha = (d.obj === "planet" ? eng.dpcol[di].a * op : op) * (d.obj || d.text ? 1 : eng.dtint[di].a);
    if (alpha <= 0.003) return;
    const [bx, by, k] = decoPlace(di, cam);
    if (d.obj) { if (Math.abs(bx - cam.x) > vis + 3 || Math.abs(by - cam.y) > vis + 3) return; }
    else if (d.img && !d.text) { // 화면 밖 이미지 건너뛰기
      const im0 = assetImg(eng.dimg[di]);
      if (im0) { const hd = 0.6 * Math.hypot(im0.width, im0.height) / 100 * Math.max(Math.abs(eng.dsx[di]), Math.abs(eng.dsy[di])) * k + 1 + Math.hypot(eng.dpvx[di], eng.dpvy[di]) * k; if (hd + vis < Math.hypot(bx - cam.x, by - cam.y)) return; }
    }
    ctx.save(); ctx.globalAlpha = clamp(alpha, 0, 1);
    if (d.blend !== "None" && BLEND[d.blend]) ctx.globalCompositeOperation = BLEND[d.blend];
    ctx.translate(bx, by);
    if (d.lockRot) ctx.rotate(cam.rot * D2R);            // 카메라 회전을 상쇄
    const pvx = eng.dpvx[di], pvy = eng.dpvy[di];
    ctx.translate(pvx * k, pvy * k);
    const r = d.rot + eng.drot[di]; if (r) ctx.rotate(r * D2R);
    ctx.translate(-pvx * k, -pvy * k);
    const sx = eng.dsx[di] * k * objMul, sy = eng.dsy[di] * k * objMul;
    if (d.obj === "floor") {
      ctx.scale(sx, sy); ctx.lineJoin = "miter"; ctx.lineCap = "butt";
      const h = 0.465, a2 = d.angle * D2R;
      strokeShape(h, 0, d.tmid ? h : Math.cos(a2) * h, d.tmid ? 0 : Math.sin(a2) * h, eng.dstyle[di], eng.dcol[di], d.tmid, Math.abs(((d.angle % 360) + 360) % 360 - 0) <= 1 || Math.abs(((d.angle % 360) + 360) % 360 - 360) <= 1);
      const ic = ICONS[eng.dicon[di]];
      if (ic) { ctx.save(); ctx.scale(0.0055, -0.0055); ctx.font = "100px 'Noto Sans KR', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "rgba(255,255,255,.92)"; ctx.fillText(ic, 0, 0); ctx.restore(); }
    } else if (d.obj === "planet") {
      drawPlanetAt(0, 0, eng.dpcol[di], Math.max(sx, sy), 1);
    } else if (d.text) {
      const kk = 0.008;
      ctx.scale(sx * kk, -sy * kk); ctx.font = "100px 'Noto Sans KR', 'Times New Roman', serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = css(d.color);
      ctx.fillText(String(eng.dtext[di]).replace(/<\/?(color|size|b|i|material|quad)[^>]*>/gi, ""), 0, 0);
    } else {
      let img = assetImg(eng.dimg[di]);
      if (img) {
        const w = img.width / 100, h = img.height / 100;
        const c = eng.dtint[di]; if (c.r < 250 || c.g < 250 || c.b < 250) img = tinted(img, eng.dimg[di], c);
        ctx.scale(sx, -sy); ctx.drawImage(img, -w / 2, -h / 2, w, h);
      }
    }
    ctx.restore();
  }
  function drawDecors(list, cam, vis) {
    if (!list.length) return;
    for (const di of list) {
      const d = L.decos[di];
      if (d.maskType === "Mask") continue;                  // 마스크 모양 자체는 그리지 않는다
      if (d.maskType === "VisibleInsideMask" || d.maskType === "VisibleOutsideMask") {
        if (!eng.dvis[di] || eng.dop[di] <= 0.003) continue;
        const shapes = L.maskShapes[d.maskTarget] || [];
        const inside = d.maskType === "VisibleInsideMask";
        if (!shapes.length) { if (!inside) drawDecoOne(di, cam, vis); continue; }
        const [A, B] = layers(), a = A.getContext("2d"), b = B.getContext("2d"), tm = mainCtx.getTransform();
        a.setTransform(1, 0, 0, 1, 0, 0); a.globalCompositeOperation = "source-over"; a.clearRect(0, 0, A.width, A.height);
        b.setTransform(1, 0, 0, 1, 0, 0); b.globalCompositeOperation = "source-over"; b.clearRect(0, 0, B.width, B.height);
        a.setTransform(tm); b.setTransform(tm);
        ctx = a; drawDecoOne(di, cam, vis);
        ctx = b; for (const m of shapes) drawDecoOne(m, cam, vis);
        ctx = mainCtx;
        a.setTransform(1, 0, 0, 1, 0, 0); a.globalCompositeOperation = inside ? "destination-in" : "destination-out"; a.drawImage(B, 0, 0); a.globalCompositeOperation = "source-over";
        mainCtx.save(); mainCtx.setTransform(1, 0, 0, 1, 0, 0); mainCtx.drawImage(A, 0, 0); mainCtx.restore();
        continue;
      }
      drawDecoOne(di, cam, vis);
    }
  }

  function planetState(t) {
    const i = tileIndexAt(L, t);
    const last = i >= L.n - 1;
    let ang, pivot = i;
    const u = t < 0 ? 0 : t - L.T[i];
    const dirSign = L.cw[i] ? -1 : 1;
    if (last) {
      const beat = 60 / L.bpmAt[i];
      ang = L.aIn[i] + dirSign * (u / beat) * 180;
    } else if (u < L.waitT[i]) ang = L.aIn[i];
    else {
      const rt = L.rotT[i];
      const p = rt > 0 ? clamp((u - L.waitT[i]) / rt, 0, 1) : 1;
      ang = L.aIn[i] + dirSign * p * L.delta[i];
    }
    return { i: pivot, ang, last };
  }

  /* ---------- 화면 후처리 (필터 / 타일 / 스크롤 / 거울) — Canvas2D 근사 ---------- */
  let pcv = null, qcv = null, noiseCv = null;
  const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  function fxAt(t) {
    const act = {};
    for (const name of Object.keys(L.fxSegs)) {
      const segs = L.fxSegs[name], k = lastLE(segs, t, (g) => g.t);
      if (k < 0) continue;
      const g = segs[k], p = g.dur > 0 ? clamp((t - g.t) / g.dur, 0, 1) : 1, v = lerp(g.from, g.to, g.ease(p));
      const vs = (v > 1 ? 1 + Math.log10(v) * 1.2 : v) * (GL_KINDS.has(g.kind) ? glitchMul : 1); // 100% 를 넘는 값은 완만하게 더 세게
      if (vs > 0.002 && g.kind && (!act[g.kind] || act[g.kind].v < vs)) act[g.kind] = { v: vs, props: g.props };
    }
    return act;
  }
  function postProcess(t, W, H) {
    const act = L.fxSegs ? fxAt(t) : {};
    const cssParts = [];
    const A = (k) => act[k] && act[k].v;
    if (A("gray")) cssParts.push(`grayscale(${Math.min(1, A("gray")) * 100}%)`);
    if (A("sepia")) cssParts.push(`sepia(${Math.min(1, A("sepia")) * 100}%)`);
    if (A("invert")) cssParts.push(`invert(${Math.min(1, A("invert")) * 100}%)`);
    if (A("blur")) cssParts.push(`blur(${(A("blur") * 7).toFixed(2)}px)`);
    if (A("contrast")) cssParts.push(`contrast(${100 + A("contrast") * 60}%) saturate(${100 + A("contrast") * 30}%)`);
    if (A("night")) cssParts.push(`grayscale(${Math.min(1, A("night")) * 100}%) sepia(${Math.min(1, A("night")) * 40}%) hue-rotate(60deg) brightness(1.2)`);
    if (A("neon")) cssParts.push(`saturate(${100 + A("neon") * 150}%) contrast(${100 + A("neon") * 30}%)`);
    if (A("funk")) cssParts.push(`hue-rotate(${A("funk") * 360}deg)`);
    const fcss = cssParts.join(" ");
    if (fcss !== lastFilter) { cv.style.filter = fcss || "none"; lastFilter = fcss; }

    // 타일 / 스크롤
    let tx = 1, ty = 1;
    if (L.tileSegs.length) { const k = lastLE(L.tileSegs, t, (g) => g.t); if (k >= 0) { const g = L.tileSegs[k], p = g.dur > 0 ? clamp((t - g.t) / g.dur, 0, 1) : 1, e = g.ease(p); tx = lerp(g.from[0], g.to[0], e); ty = lerp(g.from[1], g.to[1], e); } }
    let sx = 0, sy = 0;
    if (L.scrollSegs.length) { const k = lastLE(L.scrollSegs, t, (g) => g.t); if (k >= 0) { const g = L.scrollSegs[k]; sx = g.off[0] + g.speed[0] * (t - g.t); sy = g.off[1] + g.speed[1] * (t - g.t); } }
    const km = L.mirrorSegs.length ? lastLE(L.mirrorSegs, t, (g) => g.t) : -1;
    const mirror = km >= 0 && L.mirrorSegs[km].on;
    const needTile = Math.abs(tx - 1) > 0.001 || Math.abs(ty - 1) > 0.001 || sx || sy;
    const canvasFx = ["wave", "aberr", "noise", "pixel", "vhs", "glitch", "barsH", "barsV"].filter((k) => act[k]);
    if (!needTile && !mirror && !canvasFx.length) return;

    if (!pcv) { pcv = document.createElement("canvas"); qcv = document.createElement("canvas"); }
    if (pcv.width !== W || pcv.height !== H) { pcv.width = qcv.width = W; pcv.height = qcv.height = H; }
    const pc = pcv.getContext("2d"), qc = qcv.getContext("2d");
    const grab = () => { pc.setTransform(1, 0, 0, 1, 0, 0); pc.globalCompositeOperation = "source-over"; pc.globalAlpha = 1; pc.clearRect(0, 0, W, H); pc.drawImage(cv, 0, 0); };
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";

    if (needTile) {
      grab(); ctx.clearRect(0, 0, W, H);
      const pat = ctx.createPattern(pcv, "repeat");
      ctx.save(); ctx.translate(W / 2 - (W / 2) / tx + ((sx * 0.01 * W) % W), H / 2 - (H / 2) / ty - ((sy * 0.01 * H) % H)); ctx.scale(1 / tx, 1 / ty); ctx.fillStyle = pat; ctx.fillRect(-W * 4, -H * 4, W * 9, H * 9); ctx.restore();
    }
    if (mirror) { // 거울의 방: 본 채보 뒤로 같은 채보가 점점 작아지며 겹쳐 보이는 잔상(복도 효과)
      grab();
      const zc = Math.max(5, camAt(t).zoom), step = 0.05 * clamp(zc / 200 + 0.4, 0.6, 2.0); // 줌이 클수록 간격이 벌어짐
      ctx.save(); ctx.globalCompositeOperation = "screen";
      for (let k = 5; k >= 1; k--) {
        const sc = Math.max(0.2, 1 - k * step), al = 0.42 / (1 + k * 0.55);
        ctx.globalAlpha = al; ctx.setTransform(sc, 0, 0, sc, W / 2 * (1 - sc), H / 2 * (1 - sc));
        ctx.drawImage(pcv, 0, 0);
      }
      ctx.restore();
    }

    const wave = (v, amp, freq, spd) => {
      grab(); ctx.clearRect(0, 0, W, H);
      const step = Math.max(2, Math.round(H / 180));
      for (let y = 0; y < H; y += step) ctx.drawImage(pcv, 0, y, W, step, Math.sin(y / H * freq + t * spd) * amp * v * W, y, W, step);
    };
    const aberr = (v) => {
      grab(); const d = clamp(v * W * 0.004, 0.6, W * 0.008);
      const ch = (col, dx) => { qc.setTransform(1, 0, 0, 1, 0, 0); qc.globalCompositeOperation = "source-over"; qc.clearRect(0, 0, W, H); qc.drawImage(pcv, 0, 0); qc.globalCompositeOperation = "multiply"; qc.fillStyle = col; qc.fillRect(0, 0, W, H); ctx.drawImage(qcv, dx, 0); };
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = "lighter";
      ch("#ff0000", -d); ch("#00ff00", 0); ch("#0000ff", d);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 0.6; ctx.drawImage(pcv, 0, 0); ctx.globalAlpha = 1; // 원본을 겹쳐 중심은 또렷하게
    };
    const noise = (v) => {
      if (!noiseCv) { noiseCv = document.createElement("canvas"); noiseCv.width = noiseCv.height = 256; const nc = noiseCv.getContext("2d"), id = nc.createImageData(256, 256); for (let i = 0; i < id.data.length; i += 4) { const g = Math.random() * 255; id.data[i] = id.data[i + 1] = id.data[i + 2] = g; id.data[i + 3] = 255; } nc.putImageData(id, 0, 0); }
      ctx.save(); ctx.globalAlpha = clamp(v * 0.18, 0, 0.3); ctx.globalCompositeOperation = "overlay";
      const pat = ctx.createPattern(noiseCv, "repeat"); ctx.translate(Math.random() * 256, Math.random() * 256); ctx.fillStyle = pat; ctx.fillRect(-256, -256, W + 512, H + 512); ctx.restore();
    };
    const scan = (v) => { ctx.save(); ctx.globalAlpha = clamp(v * 0.28, 0, 0.5); ctx.fillStyle = "#000"; const st = Math.max(2, Math.round(H / 220)); for (let y = 0; y < H; y += st * 2) ctx.fillRect(0, y, W, st); ctx.restore(); };
    for (const k of canvasFx) {
      const v = act[k].v, pr = act[k].props || {};
      if (k === "wave") wave(v, 0.012, 14, 3);
      else if (k === "aberr") aberr(v);
      else if (k === "noise") noise(v);
      else if (k === "pixel") { const f = 3 + v * 14; qc.setTransform(1, 0, 0, 1, 0, 0); qc.clearRect(0, 0, W, H); qc.imageSmoothingEnabled = true; grab(); qc.drawImage(pcv, 0, 0, W / f, H / f); ctx.clearRect(0, 0, W, H); ctx.imageSmoothingEnabled = false; ctx.drawImage(qcv, 0, 0, W / f, H / f, 0, 0, W, H); ctx.imageSmoothingEnabled = true; }
      else if (k === "vhs") { wave(v, 0.004, 40, 9); aberr(v * 0.5); noise(v * 0.8); scan(v); }
      else if (k === "glitch") {
        grab(); const seed = Math.floor(t * 10), burst = rnd(seed * 5.3 + 1) < 0.45 ? 1 : 0, fr = (t * 10) % 1, env = burst * Math.sin(Math.PI * fr);
        if (env > 0.02) for (let i = 0; i < 4; i++) { const y = Math.floor(rnd(seed * 7 + i) * H), h = Math.floor((0.015 + rnd(seed * 13 + i) * 0.05) * H), dx = (rnd(seed * 3 + i) - 0.5) * 0.07 * W * v * env; ctx.drawImage(pcv, 0, y, W, h, dx, y, W, h); }
      } else if (k === "barsH" || k === "barsV") {
        const size = clamp(Number(pr.filter_Size ?? 25), 0, 100) / 100 * v * 0.5; ctx.fillStyle = "#000";
        if (k === "barsH") { ctx.fillRect(0, 0, W, H * size); ctx.fillRect(0, H * (1 - size), W, H * size); } else { ctx.fillRect(0, 0, W * size, H); ctx.fillRect(W * (1 - size), 0, W * size, H); }
      }
    }
  }

  // 파티클: 시간만으로 결정되는 방식(시크해도 같은 화면). 크기·속도 단위는 근사.
  function drawParticles(front, cam) {
    if (!L.emitters.length) return;
    for (const e of L.emitters) {
      if ((e.depth <= 0) !== front || !e.img) continue;
      const img = assetImg(e.img); if (!img) continue;
      // 이 이미터를 켜고 끄는 구간
      const iv = []; let cur = e.auto ? { s: 0, end: Infinity, clear: Infinity, rate: (e.rate[0] + e.rate[1]) / 2, sp: e.speed } : null;
      if (cur) iv.push(cur);
      for (const p of L.partEv) {
        if (p.t > T) break;
        const ev = p.ev; if (!String(ev.tag || "").split(/\s+/).some((x) => e.tags.includes(x))) continue;
        const mode = ev.targetMode || "Start";
        if (mode === "Stop") { if (cur) cur.end = Math.min(cur.end, p.t); cur = null; }
        else if (mode === "Clear") { for (const q of iv) { q.end = Math.min(q.end, p.t); q.clear = Math.min(q.clear, p.t); } cur = null; }
        else {
          if (cur) cur.end = Math.min(cur.end, p.t);
          cur = { s: p.t, end: Infinity, clear: Infinity, rate: Number(ev.emissionRate ?? (e.rate[0] + e.rate[1]) / 2), sp: Number(ev.simulationSpeed ?? e.speed * 100) / 100 };
          iv.push(cur);
        }
      }
      if (!iv.length && !L.partBurst.length) continue;
      const kz = e.lockScale ? cam.zoom / 100 : 1;
      ctx.save();
      if (e.rel === "Camera" || e.rel === "CameraAspect") { ctx.translate(cam.x, cam.y); ctx.rotate(cam.rot * D2R); }
      else if (e.rel === "Global") ctx.translate(e.pos[0], e.pos[1]);
      else ctx.translate(L.X[e.floor] + e.pos[0], L.Y[e.floor] + e.pos[1]);
      if (e.rel === "Camera" || e.rel === "CameraAspect") ctx.translate(e.pos[0] * kz, e.pos[1] * kz);
      if (e.lockRot && !(e.rel === "Camera" || e.rel === "CameraAspect")) ctx.rotate(cam.rot * D2R);
      let im = img; if (e.col.r < 250 || e.col.g < 250 || e.col.b < 250) im = tinted(img, e.img, e.col);
      let drawn = 0;
      for (const q of iv) {
        const sp = Math.max(0.01, q.sp), rate = Math.max(0.01, q.rate) * sp, lifeMaxReal = e.life[1] / sp;
        const tEnd = Math.min(T, q.end), k0 = Math.max(0, Math.floor((T - lifeMaxReal - q.s) * rate)), k1 = Math.floor((tEnd - q.s) * rate);
        for (let k = k0; k <= k1 && drawn < Math.min(e.max, 500); k++) {
          const tb = q.s + k / rate; if (tb > tEnd || tb > q.clear) break;
          const sd = k * 17.31 + e.id * 91.7 + q.s;
          const life = lerp(e.life[0], e.life[1], rnd(sd + 1)), age = (T - tb) * sp;
          if (age < 0 || age > life) continue;
          if (T > q.clear) continue;
          const u = age / life;
          let al = 1;
          if (e.grad && e.grad.length) { const g = e.grad; al = g[g.length - 1].a; for (let j = 0; j < g.length - 1; j++) if (u >= g[j].t && u <= g[j + 1].t) { al = lerp(g[j].a, g[j + 1].a, (u - g[j].t) / Math.max(1e-6, g[j + 1].t - g[j].t)); break; } if (u < g[0].t) al = g[0].a; }
          al *= e.col.a; if (al <= 0.005) continue;
          const vx = lerp(e.vel[0][0], e.vel[1][0], rnd(sd + 2)), vy = lerp(e.vel[0][1], e.vel[1][1], rnd(sd + 3));
          const px = (rnd(sd + 4) - 0.5) * (e.scale[0] / 100) + vx * age, py = (rnd(sd + 5) - 0.5) * (e.scale[1] / 100) + vy * age;
          const sw = lerp(e.size[0], e.size[1], rnd(sd + 6)) / 100, sh = sw * (e.size[1] === e.size[0] ? 1 : 1);
          ctx.globalAlpha = clamp(al, 0, 1);
          ctx.save(); ctx.translate(px * kz, py * kz); ctx.scale(kz, -kz);
          const w = Math.min(img.width / 100 * sw / 10, 400), h = Math.min(img.height / 100 * sh / 10, 400);
          ctx.drawImage(im, -w / 2, -h / 2, w, h); ctx.restore(); drawn++;
        }
      }
      // EmitParticle: 한 번에 count 개 방출
      for (const bu of L.partBurst) {
        if (bu.t > T) break;
        if (!String(bu.ev.tag || "").split(/\s+/).some((x) => e.tags.includes(x))) continue;
        const age0 = (T - bu.t) * e.speed; if (age0 > e.life[1] + 0.01) continue;
        const cnt = Math.min(200, Number(bu.ev.count) || 1);
        for (let k = 0; k < cnt; k++) {
          const sd = k * 13.7 + bu.t * 31.1 + e.id * 7.3, life = lerp(e.life[0], e.life[1], rnd(sd + 1)); if (age0 > life) continue;
          const u = age0 / life; let al = 1;
          if (e.grad && e.grad.length) { const g = e.grad; al = g[g.length - 1].a; for (let j = 0; j < g.length - 1; j++) if (u >= g[j].t && u <= g[j + 1].t) { al = lerp(g[j].a, g[j + 1].a, (u - g[j].t) / Math.max(1e-6, g[j + 1].t - g[j].t)); break; } if (u < g[0].t) al = g[0].a; }
          al *= e.col.a; if (al <= 0.005) continue;
          const vx = lerp(e.vel[0][0], e.vel[1][0], rnd(sd + 2)), vy = lerp(e.vel[0][1], e.vel[1][1], rnd(sd + 3));
          const px = (rnd(sd + 4) - 0.5) * (e.scale[0] / 100) + vx * age0, py = (rnd(sd + 5) - 0.5) * (e.scale[1] / 100) + vy * age0, sw = lerp(e.size[0], e.size[1], rnd(sd + 6)) / 100;
          ctx.globalAlpha = clamp(al, 0, 1); ctx.save(); ctx.translate(px * kz, py * kz); ctx.scale(kz, -kz);
          const w = Math.min(img.width / 100 * sw / 10, 400), h = Math.min(img.height / 100 * sw / 10, 400); ctx.drawImage(im, -w / 2, -h / 2, w, h); ctx.restore();
        }
      }
      ctx.restore(); ctx.globalAlpha = 1;
    }
  }

  // 레벨 제목 텍스트(SetDefaultText): 색(투명도)·위치·내용을 시간에 따라 바꾼다. 화면 고정 오버레이.
  function richLines(str, baseCol) {
    const lines = [[]]; let size = 36, col = baseCol, bold = false, ital = false;
    const re = /<(\/?)(size|color|b|i)(?:=([^>]*))?>|([^<]+)|</g; let m;
    while ((m = re.exec(String(str).replace(/\\n/g, "\n")))) {
      if (m[4] !== undefined) { m[4].split("\n").forEach((part, k) => { if (k > 0) lines.push([]); if (part) lines[lines.length - 1].push({ txt: part, size, col, bold, ital }); }); continue; }
      if (!m[2]) continue;
      const close = m[1] === "/", tg = m[2];
      if (tg === "size") size = close ? 36 : Number(m[3]) || 36;
      else if (tg === "color") col = close ? baseCol : (hex(String(m[3] || "").replace(/^#/, ""), baseCol) || baseCol);
      else if (tg === "b") bold = !close; else if (tg === "i") ital = !close;
    }
    return lines;
  }
  function drawTitle(t, W, H) {
    const ds = L.defText; if (!ds || !ds.length) return;
    const tcOf = (d) => (d.ev.defaultTextColor ? hex(d.ev.defaultTextColor, null) : null);
    const colAt = (upto, tt, c0) => { // 앞쪽 upto 개 이벤트를 tt 시각에 평가한 색
      let c = c0;
      for (let j = 0; j < upto; j++) {
        const d = ds[j], tc = tcOf(d); if (!tc || d.t > tt) continue;
        const p = d.dur > 0 ? d.ease(clamp((tt - d.t) / d.dur, 0, 1)) : 1, f = d.from;
        c = p >= 1 ? { r: tc.r, g: tc.g, b: tc.b, a: tc.a } : { r: lerp(f.r, tc.r, p), g: lerp(f.g, tc.g, p), b: lerp(f.b, tc.b, p), a: lerp(f.a, tc.a, p) };
      }
      return c;
    };
    const c00 = { r: 255, g: 255, b: 255, a: 1 };
    if (!ds[0].from) for (let j = 0; j < ds.length; j++) ds[j].from = colAt(j, ds[j].t, c00); // 각 이벤트가 시작될 때의 색(한 번만 계산)
    let pos = [0, 0], text = null;
    for (const d of ds) { if (d.t > t) break; const e = d.ev; if (Array.isArray(e.levelTitlePosition)) pos = [Number(e.levelTitlePosition[0]) || 0, Number(e.levelTitlePosition[1]) || 0]; if (typeof e.levelTitleText === "string") text = e.levelTitleText; }
    const c = colAt(ds.length, t, c00);
    if (c.a <= 0.01) return;
    const lines = richLines(text !== null ? text : [L.S.artist, L.S.song].filter(Boolean).join(" - "), { r: c.r, g: c.g, b: c.b, a: 1 });
    const k = H / 1080, cx = W / 2 + pos[0] * k * 1.0, cy = H / 2 - pos[1] * k;
    ctx.save(); ctx.globalAlpha = clamp(c.a, 0, 1); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    let y = cy - ((lines.length - 1) * 0.6 * 36 * k) / 2;
    for (const ln of lines) {
      const tot = ln.reduce((s2, sg) => { ctx.font = `${sg.ital ? "italic " : ""}${sg.bold ? "700 " : ""}${Math.max(6, sg.size * k)}px system-ui, sans-serif`; return s2 + ctx.measureText(sg.txt).width; }, 0);
      let x = cx - tot / 2, lh = 0;
      ctx.textAlign = "left";
      for (const sg of ln) { const fpx = Math.max(6, sg.size * k); ctx.font = `${sg.ital ? "italic " : ""}${sg.bold ? "700 " : ""}${fpx}px system-ui, sans-serif`; ctx.fillStyle = css(sg.col); ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 4 * k; ctx.fillText(sg.txt, x, y); x += ctx.measureText(sg.txt).width; lh = Math.max(lh, fpx); }
      y += lh * 1.2;
    }
    ctx.restore();
  }

  function render() {
    resize();
    const W = cv.width, H = cv.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    const kb = lastLE(L.bgEv, T, (b) => b.t);
    const bgs = kb >= 0 ? L.bgStates[kb] : L.bgBase;
    ctx.fillStyle = css(bgs.color);
    ctx.fillRect(0, 0, W, H);
    overlayFlash("Background", T, W, H);

    eng.advance(T);
    const cam = camAt(T);
    // 화면 흔들림
    let shx = 0, shy = 0;
    if (L.shakes.length) {
      const k = lastLE(L.shakes, T, (s) => s.t);
      for (let i = k; i >= 0 && i > k - 20; i--) {
        const s = L.shakes[i];
        if (T > s.t + s.dur) continue;
        const p = s.dur > 0 ? clamp((T - s.t) / s.dur, 0, 1) : 1;
        const e = s.ev, el = T - s.t;
        const sm = (x) => x * x * (3 - 2 * x);
        const fade = bool(e.fadeOut, true) ? 1 - sm(p) : 1, attack = sm(clamp(el / 0.07, 0, 1));
        const stN = Math.max(0, Number(e.strength ?? 100)) / 100, stS = stN <= 1 ? stN : Math.min(4, 1 + Math.log10(stN) * 1.5); // 강도: 맵 값 그대로(큰 값은 완만하게)
        const amp = stS * 0.35 * fade * attack * (cam.zoom / 100) * shakeMul;
        // 부드러운 값 노이즈 (낮은 주파수 + 약한 고주파) — 끊기는 사인파 합 대신 사용
        const sn = (x, seed) => { const i = Math.floor(x), f = x - i, u = f * f * f * (f * (f * 6 - 15) + 10); return lerp(rnd(i * 1.7 + seed), rnd((i + 1) * 1.7 + seed), u) * 2 - 1; };
        const hz = clamp(Number(e.frequency ?? 0) || 9 * Math.sqrt(Math.max(0.05, Number(e.intensity ?? 100) / 100)), 1.5, 22), x = el * hz + i * 3.1; // 빈도: intensity 값에 따라
        shx += amp * (0.8 * sn(x, 11.3) + 0.2 * sn(x * 2.3, 5.7)); shy += amp * (0.8 * sn(x + 17.9, 23.1) + 0.2 * sn(x * 2.3 + 9.4, 41.2));
      }
    }
    {
      const nowMs = performance.now(), dtS = clamp((nowMs - (shLast || nowMs)) / 1000, 0, 0.1); shLast = nowMs;
      const al = 1 - Math.exp(-dtS * 45);
      if (!shx && !shy && Math.abs(shPx) + Math.abs(shPy) < 1e-4) { shPx = shPy = 0; } else { shPx += (shx - shPx) * al; shPy += (shy - shPy) * al; shx = shPx; shy = shPy; }
    }
    const ppt = ((H / VIEW_TILES) * 100 * viewScale) / Math.max(5, cam.zoom);
    drawBgImage(bgs, cam, W, H, ppt);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(cam.rot * D2R);
    ctx.scale(ppt, -ppt);
    ctx.translate(-(cam.x + shx), -(cam.y + shy));
    ctx.lineCap = "butt"; ctx.lineJoin = "miter"; ctx.miterLimit = 2.2;

    drawDecors(decLists()[0], cam, (0.5 * Math.hypot(W, H)) / ppt);
    drawParticles(false, cam);
    const R = (0.5 * Math.hypot(W, H)) / ppt + 3;
    const cx = cam.x + shx, cy = cam.y + shy;
    const an = (() => { const k = lastLE(L.animEv, T, (e) => e.t); return k < 0 ? L.animBase : L.animEv[k].state; })();
    const animated = an.appear || an.disappear;
    for (let i = 0; i < L.n; i++) {
      const x = L.X[i] + eng.dx[i], y = L.Y[i] + eng.dy[i];
      if (Math.abs(x - cx) > R || Math.abs(y - cy) > R) continue;
      let al = eng.op[i], sc = 1;
      if (al <= 0.002) continue;
      if (animated) { const lk = tileLook(i, T, an); if (!lk) continue; al *= lk[0]; sc = lk[1]; }
      drawTile(i, al, sc, eng.cm[i], tileColor(i));
    }
    ctx.globalAlpha = 1;

    drawDecors(decLists()[1], cam, (0.5 * Math.hypot(W, H)) / ppt);
    drawParticles(true, cam);
    // 공
    const ps = planetState(T);
    const pi = ps.i, a = ps.ang * D2R;
    const nxt = Math.min(L.n - 1, pi + 1);
    const pvx = L.X[pi] + eng.dx[pi], pvy = L.Y[pi] + eng.dy[pi];
    let ox = 0, oy = 0;
    if (!ps.last) {
      const span = L.T[pi + 1] - L.T[pi], p = span > 0 ? clamp((T - L.T[pi]) / span, 0, 1) : 1;
      ox = (eng.dx[nxt] - eng.dx[pi] + L.SHX[pi]) * p; oy = (eng.dy[nxt] - eng.dy[pi] + L.SHY[pi]) * p;
    }
    const sc = (list, d) => { const k = lastLE(list, T, (e) => e.t); return k < 0 ? d : list[k].v; };
    const RR = sc(L.rScale, 100) / 100, PS = sc(L.pScale, 100) / 100;
    const mx = pvx + Math.cos(a) * RR + ox, my = pvy + Math.sin(a) * RR + oy;
    ctx.lineWidth = 0.025; ctx.strokeStyle = "rgba(255,255,255,.12)"; ctx.beginPath(); ctx.arc(pvx, pvy, Math.abs(RR), 0, Math.PI * 2); ctx.stroke();
    const pivotCol = pi % 2 === 0 ? RED : BLUE, moveCol = pi % 2 === 0 ? BLUE : RED;
    const rgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
    if (PS > 0.01) { drawPlanetAt(pvx, pvy, rgb(pivotCol), PS, 1); drawPlanetAt(mx, my, rgb(moveCol), PS, 1); }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    overlayFlash("Foreground", T, W, H);

    // 블룸 (근사)
    const kbl = lastLE(L.bloomEv, T, (b) => b.t);
    const bl = kbl >= 0 ? L.bloomStates[kbl] : null;
    if (bl && bl.on) {
      sctx.clearRect(0, 0, small.width, small.height);
      sctx.imageSmoothingEnabled = true;
      sctx.drawImage(cv, 0, 0, small.width, small.height);
      ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.globalAlpha = clamp(bl.intensity / 100, 0, 2) * 0.55;
      ctx.drawImage(small, 0, 0, W, H);
      ctx.restore();
    }

    postProcess(T, W, H);
    drawTitle(T, W, H);

    // 히트음
    if (ps.i !== lastIdx) {
      if (playing && hitOn && ps.i > lastIdx && ps.i - lastIdx < 4) for (let k = 0; k < Math.min(2, ps.i - lastIdx); k++) tick();
      lastIdx = ps.i;
    }
  }

  function tick() {
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "square"; o.frequency.value = 1320;
      g.gain.setValueAtTime(0.12 * vol, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.06);
      o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.07);
    } catch (e) { /* 소리 실패는 무시 */ }
  }

  /* ---------- 재생 제어 ---------- */
  const el = {
    shk: $("#c-shk"), obj: $("#c-obj"), gl: $("#c-gl"), play: $("#c-play"), seek: $("#c-seek"), time: $("#c-time"), rate: $("#c-rate"), hit: $("#c-hit"), vol: $("#c-vol"), off: $("#c-off"),
    fs: $("#c-fs"), zoom: $("#c-zoom"), empty: $("#empty"), info: $("#info"), infoBody: $("#info-body"), infoBtn: $("#c-info"), title: $("#hud-title"), msg: $("#pmsg"),
  };
  const fmt = (s) => { const neg = s < 0; s = Math.abs(s); const m = Math.floor(s / 60), r = s - m * 60; return (neg ? "-" : "") + m + ":" + r.toFixed(2).padStart(5, "0"); };
  function say(t, bad) { el.msg.textContent = t || ""; el.msg.className = "pmsg" + (bad ? " bad" : ""); }

  function audioPos() { return T + offsetMs / 1000; }
  function syncAudio() {
    if (!audio) return;
    audio.playbackRate = clamp(pitch * rate, 0.0625, 16);
    audio.volume = vol;
    const ap = audioPos();
    if (!playing || ap < 0 || ap >= (audio.duration || Infinity)) { if (!audio.paused) audio.pause(); return; }
    if (audio.paused) { audio.currentTime = ap; audio.play().catch(() => {}); }
    else if (Math.abs(audio.currentTime - ap) > 0.12) audio.currentTime = ap;
  }
  function setPlaying(v) {
    if (!L) return;
    if (v && T >= L.end - 0.01) seekTo(-L.pre);
    playing = v; el.play.textContent = v ? "일시정지" : "재생"; el.play.setAttribute("aria-pressed", String(v));
    lastTs = 0; syncAudio();
  }
  let pendingSeek = false;
  function seekTo(t) {
    if (!L) return;
    T = clamp(t, -L.pre, L.end);
    pendingSeek = true;            // 무거운 상태 재계산은 프레임당 한 번만 (슬라이더를 끌 때 버벅임 방지)
    if (audio) audio.pause();
  }
  function loop(ts) {
    requestAnimationFrame(loop);
    if (!L) return;
    if (pendingSeek) { pendingSeek = false; eng.seek(T); lastIdx = tileIndexAt(L, T); syncAudio(); }
    if (playing) {
      if (lastTs) T += Math.min(0.1, (ts - lastTs) / 1000) * rate * pitch;
      lastTs = ts;
      if (T >= L.end) { T = L.end; setPlaying(false); }
      syncAudio();
    }
    const tr0 = performance.now(); render();
    emaMs = emaMs * 0.92 + (performance.now() - tr0) * 0.08;
    if (--rsCool <= 0) { // 프레임이 오래 걸리면 해상도를 낮추고, 여유가 있으면 다시 올린다
      if (emaMs > 18 && rs > 0.5) { rs = Math.max(0.5, rs - 0.125); rsCool = 45; }
      else if (emaMs < 7 && rs < 1) { rs = Math.min(1, rs + 0.125); rsCool = 90; }
    }
    el.time.textContent = fmt(Math.min(T, L.info.duration)) + " / " + fmt(L.info.duration);
    if (document.activeElement !== el.seek) el.seek.value = T;
  }

  /* ---------- 불러오기 ---------- */
  function loadMap(text, name) {
    let obj;
    try { obj = parseAdofai(text); } catch (e) { say("파일을 읽지 못했습니다. .adofai 파일이 맞는지 확인해 주세요.", true); return; }
    let lv;
    try { lv = buildLevel(obj); } catch (e) { say(e.message || "맵을 해석하지 못했습니다.", true); return; }
    L = lv; eng = new Engine(L); lastFilter = "x";
    mapKey = String(name || L.S.song || "map") + "|" + L.n; applyMapFx();
    pitch = clamp((Number(L.S.pitch) || 100) / 100, 0.1, 5);
    offsetMs = Number(L.S.offset) || 0; el.off.value = Math.round(offsetMs);
    el.seek.min = -L.pre; el.seek.max = L.end; el.seek.step = 0.01;
    T = -L.pre; eng.seek(T); lastIdx = 0; playing = false; el.play.textContent = "재생";
    el.empty.classList.add("hidden");
    ["c-shk", "c-gl", "c-obj", "c-zoom", "c-play", "c-seek", "c-rate", "c-hit", "c-vol", "c-off", "c-info", "c-fs"].forEach((id) => ($("#" + id).disabled = false));
    const title = [L.S.artist, L.S.song].filter(Boolean).join(" - ").replace(/<\/?(color|size|b|i|material|quad)[^>]*>/gi, "") || name;
    el.title.textContent = title; el.title.style.display = L.defText.length ? "none" : ""; document.title = title + " · 맵 테스트";
    infoArgs = [L, obj, name]; renderInfo(L, obj, name);
    say(`불러왔습니다 · 타일 ${L.n.toLocaleString()}개.` + (audio ? " 음악도 불러왔습니다." : " 음악 파일을 같이 불러오면 소리가 재생됩니다."));
  }
  function renderInfo(Lv, obj, name) {
    const I = Lv.info, S = Lv.S, esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const rows = [["곡", String(S.song ?? "").replace(/<[^>]*>/g, "")], ["아티스트", String(S.artist ?? "").replace(/<[^>]*>/g, "")], ["제작자", S.author], ["파일", name], ["타일 수", I.tiles.toLocaleString()],
      ["BPM", I.bpmMin === I.bpmMax ? I.bpmMin.toFixed(1) : `${I.bpmMin.toFixed(1)} ~ ${I.bpmMax.toFixed(1)}`], ["길이", fmt(I.duration)], ["오프셋", (Number(S.offset) || 0) + " ms"], ["피치", (Number(S.pitch) || 100) + "%"]];
    let h = rows.filter((r) => r[1] !== undefined && r[1] !== "").map((r) => `<div class="irow"><span>${esc(r[0])}</span><b>${esc(r[1])}</b></div>`).join("");
    const list = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<code>${esc(k)}<i>${v}</i></code>`).join("");
    h += `<h3>적용되는 이벤트</h3><div class="chips">${list(I.supported) || "<em>없음</em>"}</div>`;
    const un = list(I.unsupported);
    h += `<h3>적용되지 않는 이벤트</h3><div class="chips off">${un || "<em>없음</em>"}</div>`;
    if (I.images.length) {
      const miss = I.images.filter((n) => !assets.has(normKey(n)) && !assets.has(normKey(n).split("/").pop()));
      h += miss.length ? `<p class="note">이미지 ${miss.length}/${I.images.length}개가 없어 표시되지 않습니다. 맵 폴더째로 불러와 주세요.<br>${miss.slice(0, 6).map(esc).join(", ")}${miss.length > 6 ? " …" : ""}</p>` : `<p class="note">이미지 ${I.images.length}개 모두 불러왔습니다.</p>`;
    }
    if (I.unsupportedFilters.length) h += `<p class="note">미적용 필터: ${I.unsupportedFilters.map(esc).join(", ")}</p>`;
    el.infoBody.innerHTML = h;
  }
  function loadAudio(file) {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    if (audio) audio.pause();
    audioUrl = URL.createObjectURL(file);
    audio = new Audio(audioUrl); audio.preload = "auto";
    audio.addEventListener("error", () => { say("이 음악 파일은 브라우저에서 재생할 수 없습니다. (mp3 / ogg / wav 권장)", true); audio = null; });
    say("음악을 불러왔습니다: " + file.name);
    syncAudio();
  }
  const isAudio = (f) => /^audio\//.test(f.type) || /\.(mp3|ogg|wav|m4a|flac|aac|opus|oga)$/i.test(f.name);
  const isImage = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name);
  const isMap = (f) => /\.(adofai|json|txt)$/i.test(f.name);
  /* ---------- ZIP (외부 라이브러리 없이 브라우저 내장 압축 해제 사용) ---------- */
  const dec = (bytes, flag) => {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { /* utf-8 아님 */ }
    try { return new TextDecoder("euc-kr").decode(bytes); } catch (e) { return new TextDecoder().decode(bytes); }
  };
  async function inflateRaw(bytes) {
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unzip(file) {
    const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer);
    let e = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("zip 파일 구조를 찾지 못했습니다.");
    const count = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
    if (count === 0xffff || p === 0xffffffff) throw new Error("zip64 형식은 지원하지 않습니다. 폴더로 풀어서 불러와 주세요.");
    const out = [];
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = dec(buf.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (name.endsWith("/") || /(^|\/)(__MACOSX|\.DS_Store)/.test(name)) continue;
      const ds = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
      let data = buf.subarray(ds, ds + csize);
      if (method === 8) data = await inflateRaw(data); else if (method !== 0) continue;
      const f = new File([data], name.split("/").pop(), { type: "" });
      try { Object.defineProperty(f, "webkitRelativePath", { value: name }); } catch (err) { /* 무시 */ }
      out.push(f);
    }
    return out;
  }
  async function expandZips(files) {
    const out = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) {
        try { say(`압축 파일을 푸는 중… (${f.name})`); out.push(...(await unzip(f))); } catch (e) { say("압축을 풀지 못했습니다: " + (e.message || e), true); }
      } else out.push(f);
    }
    return out;
  }
  function takeFiles(list) {
    const raw = [...list];
    if (raw.some((f) => /\.zip$/i.test(f.name))) { expandZips(raw).then((fs) => { if (fs.length) takeFiles(fs); }); return; }
    const files = raw;
    const imgs = files.filter(isImage), audios = files.filter(isAudio), maps = files.filter((f) => /\.adofai$/i.test(f.name) || (isMap(f) && files.length === 1));
    imgs.forEach(addAsset);
    if (imgs.length) say(`이미지 ${imgs.length}개를 불러왔습니다.`);
    if (audios.length) loadAudio(audios.sort((a, b) => b.size - a.size)[0]);
    if (maps.length) {
      // 여러 개면: main > level > (backup/test/old 등 제외) 가장 큰 파일 순으로 고른다
      const bad = /backup|test|\bold\b|\.bak|copy|임시/i, good = maps.filter((f) => !bad.test(f.name));
      const pick = maps.find((f) => /^main\.adofai$/i.test(f.name)) || maps.find((f) => /^level\.adofai$/i.test(f.name)) || [...(good.length ? good : maps)].sort((x, y) => y.size - x.size)[0];
      if (pick.size > 60 * 1024 * 1024) { say("파일이 너무 큽니다 (60MB 이하).", true); return; }
      pick.text().then((t) => { loadMap(t, pick.name); if (imgs.length) say(`불러왔습니다 · 타일 ${L ? L.n.toLocaleString() : 0}개 · 이미지 ${imgs.length}개` + (maps.length > 1 ? ` · .adofai ${maps.length}개 중 ${pick.name} 선택` : "")); });
    } else if (infoArgs) renderInfo(...infoArgs);
    if (!imgs.length && !audios.length && !maps.length) say("지원하지 않는 파일입니다.", true);
  }
  async function walkEntries(entries) {
    const out = [];
    async function walk(en, path) {
      if (en.isFile) await new Promise((res) => en.file((f) => { try { Object.defineProperty(f, "webkitRelativePath", { value: path + f.name }); } catch (e) { /* 무시 */ } out.push(f); res(); }, () => res()));
      else if (en.isDirectory) {
        const rd = en.createReader(); let batch;
        do { batch = await new Promise((res) => rd.readEntries(res, () => res([]))); for (const c of batch) await walk(c, path + en.name + "/"); } while (batch.length);
      }
    }
    for (const en of entries) await walk(en, "");
    return out;
  }

  /* ---------- 이벤트 연결 ---------- */
  $("#f-map").addEventListener("change", (e) => { takeFiles(e.target.files); e.target.value = ""; });
  $("#f-dir").addEventListener("change", (e) => { takeFiles(e.target.files); e.target.value = ""; });
  $("#f-audio").addEventListener("change", (e) => { takeFiles(e.target.files); e.target.value = ""; });
  ["dragover", "dragenter"].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); document.body.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); if (ev === "drop" || e.target === document.documentElement || !e.relatedTarget) document.body.classList.remove("drag"); }));
  window.addEventListener("drop", (e) => {
    const dt = e.dataTransfer; if (!dt) return;
    const ents = dt.items ? [...dt.items].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean) : [];
    if (ents.some((x) => x.isDirectory)) { say("폴더를 읽는 중…"); walkEntries(ents).then(takeFiles); }
    else if (dt.files.length) takeFiles(dt.files);
  });
  el.play.addEventListener("click", () => setPlaying(!playing));
  el.seek.addEventListener("input", () => seekTo(Number(el.seek.value)));
  el.rate.addEventListener("change", () => { rate = Number(el.rate.value) || 1; syncAudio(); });
  el.hit.addEventListener("change", () => { hitOn = el.hit.checked; });
  el.vol.addEventListener("input", () => { vol = Number(el.vol.value); syncAudio(); });
  el.off.addEventListener("change", () => { offsetMs = Number(el.off.value) || 0; if (audio) audio.pause(); syncAudio(); });
  el.infoBtn.addEventListener("click", () => el.info.classList.toggle("hidden"));
  $("#info-close").addEventListener("click", () => el.info.classList.add("hidden"));
  el.fs.addEventListener("click", () => {
    const st = $("#stage");
    if (document.fullscreenElement) document.exitFullscreen(); else if (st.requestFullscreen) st.requestFullscreen();
  });
  window.addEventListener("keydown", (e) => {
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.type !== "range") return;
    if (!L) return;
    if (e.code === "Space") { e.preventDefault(); setPlaying(!playing); }
    else if (e.code === "ArrowLeft") { e.preventDefault(); seekTo(T - (e.shiftKey ? 1 : 5)); }
    else if (e.code === "ArrowRight") { e.preventDefault(); seekTo(T + (e.shiftKey ? 1 : 5)); }
    else if (e.code === "Home") seekTo(-L.pre);
  });
  // 맵마다 흔들림/글리치 세기를 따로 기억 (브라우저 저장소가 막혀 있으면 그냥 기본값)
  let mapKey = "";
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 무시 */ } };
  function applyMapFx() {
    const sv = Number(lsGet("adofaiPlayer:shk:" + mapKey)), gv = Number(lsGet("adofaiPlayer:gl:" + mapKey));
    el.shk.value = Number.isFinite(sv) && lsGet("adofaiPlayer:shk:" + mapKey) !== null ? sv : 100; el.gl.value = Number.isFinite(gv) && lsGet("adofaiPlayer:gl:" + mapKey) !== null ? gv : 100;
    shakeMul = Number(el.shk.value) / 100; glitchMul = Number(el.gl.value) / 100;
    const ov = lsGet("adofaiPlayer:obj:" + mapKey); el.obj.value = ov !== null && Number.isFinite(Number(ov)) ? Number(ov) : 100; objMul = Number(el.obj.value) / 100;
  }
  el.obj.addEventListener("input", () => { objMul = Number(el.obj.value) / 100; lsSet("adofaiPlayer:obj:" + mapKey, el.obj.value); });
  el.shk.addEventListener("input", () => { shakeMul = Number(el.shk.value) / 100; lsSet("adofaiPlayer:shk:" + mapKey, el.shk.value); });
  el.gl.addEventListener("input", () => { glitchMul = Number(el.gl.value) / 100; lsSet("adofaiPlayer:gl:" + mapKey, el.gl.value); });
  el.zoom.addEventListener("input", () => { viewScale = Number(el.zoom.value) / 100; });
  cv.addEventListener("wheel", (e) => { e.preventDefault(); viewScale = clamp(viewScale * (e.deltaY > 0 ? 0.92 : 1.08), 0.2, 2); el.zoom.value = Math.round(viewScale * 100); }, { passive: false });
  el.vol.value = vol;
  window.addEventListener("resize", resize);
  requestAnimationFrame(loop);

  // 테스트/디버그용 훅
  window.__player = { get T() { return T; }, seek: seekTo, play: setPlaying, get level() { return L; }, cam: (t) => camAt(t), eng: () => eng, loadMap };
})();
