// Draws the cat with a signed-distance-field shader (WebGL2).
// View space: x right, y up the screen, z towards the viewer. 1 unit = 1 CSS px at scale 1.
(function () {
  'use strict';

  const CAPSULES = 23; // torso, neck, 4 x (upper, lower, paw), 8 tail segments, belly
  const VIEW = { left: 104, right: 104, up: 136, down: 64 }; // visible box around the root, in units

  const VERT = `#version 300 es
  void main() {
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(p * 2. - 1., 0., 1.);
  }`;

  // Geometry, coat and expression code shared by the draw pass and the pick pass. The pick pass runs
  // the very same map() and the very same per-part frames, so a stroke lands where it was drawn.
  const GEO = `#version 300 es
  precision highp float;
  uniform vec4 uA[${CAPSULES}], uB[${CAPSULES}];
  uniform vec3 uHead, uSkull;
  uniform mat3 uHeadInv;
  uniform vec3 uEarL, uEarR, uEarRoot, uEarHang;
  uniform vec4 uEye;       // open, lookX, lookY, mode (0 ring, 1 happy, 2 dizzy, 3 screwed up)
  uniform vec4 uMood;      // hair on end, hissing, cross (lids slant inwards), wide eyes
  uniform vec3 uMelt;      // how far legs melt into the body, into each other, and the head into the neck
  uniform vec4 uFace;      // mouth open, spinner alpha, spinner phase, spiral phase
  uniform vec4 uBox;       // left, down, right, up of the cat with some room for its edge
  uniform vec4 uView;      // left, down (units), units per pixel, sin(elevation)
  uniform vec3 uLight;
  uniform vec3 uFur, uIris, uSheen;
  uniform vec3 uStripe, uPale, uFwd, uSide, uUp; // markings, and the body's own directions
  uniform int uTabby;
  uniform vec3 uEyeKind;  // 0 ring, 1 ring filled with uWhite, 2 dot with a glint, 4 large and dark in a ring of uWhite, 5 white under a heavy lid; pen width; size
  uniform vec3 uWhite;
  uniform vec4 uEarShape; // radius at the root and at the tip, how round the sides are, how flat it is
  uniform vec4 uSnout;    // y, how far it reaches, radius (0: none), how narrow
  uniform vec2 uEyeAt;    // azimuth and elevation of the eyes on the skull
  uniform vec3 uIris2, uThird, uNose; // the second eye, one more colour of the coat, the nose
  uniform vec3 uAccent;   // the custom accent colour (patches / points / bicolour white)
  uniform float uShade, uStripes; // soft 3D fur shading amount; stripe strength (0..2)
  uniform int uCoat;      // which markings, see looks.js
  uniform float uTongue, uPupil, uFluff, uSeed;
  uniform vec4 uInner, uBlush; // colour of the inside of the ears and of the cheeks, and how much of it
  uniform vec3 uEarFlat;
  uniform float uRump;
  uniform vec4 uPuff, uEyeForm; // eyes: wide for their height, slant, how far the lid hangs, a lash
  uniform vec2 uNoseSize;  // of a cat: width, height
  uniform vec3 uBead;     // size of a dog's nose, width of its smile; how high a cat's nose sits
  uniform vec4 uCheek;    // x, y, radius (0: none), depth
  uniform float uStandard; // 1: the fixed hand-drawn cow / calico, not a seeded one
  uniform int uPaintCount; // valid paint marks (0 when there are none, so paintOn is skipped)
  uniform float uPlain;    // 1: paint over plain fur instead of the markings
  uniform highp sampler2D uMarks;      // packed marks: two texels each (part, x, y, z; r, g, b, signed radius)
  uniform highp sampler2D uPaintHeads; // per-part 16^3 cells, one link index + 1 per cell
  uniform highp sampler2D uPaintLinks; // mark index and next link index + 1

  const float NEAR = 96., FAR = -96.;

  float smin(float a, float b, float k) {
    float h = max(k - abs(a - b), 0.) / k;
    return min(a, b) - h * h * k * .25;
  }
  float cap(vec3 p, int i) {
    vec3 pa = p - uA[i].xyz, ba = uB[i].xyz - uA[i].xyz;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.);
    return length(pa - ba * h) - mix(uA[i].w, uB[i].w, h);
  }
  float ear(vec3 q, vec3 tip) {
    float s = sign(tip.x);
    vec3 base = vec3(s * uEarRoot.x, uEarRoot.yz);
    vec3 pa = q - base, ba = tip - base;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.);
    if (uEarFlat.x > 0.) { // a flat leaf: two circles, a large one at the root and a small one at the tip, and the straight sides that touch both
      float len = length(ba); vec3 up = ba / len, fw = vec3(s * uEarFlat.y, 0., 1.); fw = normalize(fw - up * dot(fw, up));
      vec2 c = vec2(dot(pa, cross(up, fw)), dot(pa, fw) / uEarFlat.x); float x = length(c), y = dot(pa, up);
      float b = (uEarShape.x - uEarShape.y) / len, a = sqrt(1. - b * b), k = a * y - b * x;
      vec2 way = k < 0. ? vec2(x, y) : k > a * len ? vec2(x, y - len) : vec2(a, b); // away from the nearest point, which is one unit of distance ...
      float d = k < 0. ? length(way) - uEarShape.x : k > a * len ? length(way) - uEarShape.y : a * x + b * y - uEarShape.x;
      way /= max(length(way), 1e-4);
      return d / max(length(vec2(way.x * length(vec2(c.x, c.y / uEarFlat.x)) / max(x, 1e-3), way.y)), 1.) * .97; // ... only as far as the ear is not flattened
    }
    vec3 d = pa - ba * h, f = vec3(uEarShape.w, 1., 1.);
    float l = length(d * f);
    return (l - mix(uEarShape.x, uEarShape.y, pow(h, uEarShape.z))) * .84 * l / max(length(d * f * f), 1e-3);
  }
  float skull(vec3 q) {
    float a = length(q / uSkull), b = length(q / (uSkull * uSkull));
    return a * (a - 1.) / max(b, 1e-4);
  }
  float round3(vec3 q) { // skull with cheeks
    float d = skull(q);
    if (uPuff.z > 0.) d = smin(d, length(vec3(abs(q.x) - uPuff.w, (q.y - uPuff.x) * 1.12, q.z - uPuff.y)) - uPuff.z, 4.);
    return uCheek.z < 1. ? d : smin(d, length(vec3(abs(q.x) - uCheek.x, q.y - uCheek.y, q.z - uCheek.w) * vec3(1., 1.1, 1.)) - uCheek.z, 8.);
  }
  float snout(vec3 q) { // a blunt cone in front of the skull
    vec3 a = vec3(q.x * uSnout.w, q.y - uSnout.x, q.z);
    float h = clamp(a.z / uSnout.y, .3, 1.);
    return (length(a - vec3(0., 0., h * uSnout.y)) - uSnout.z * mix(1.22, 1., h)) / uSnout.w;
  }
  vec3 noseAt() { return vec3(0., uSnout.x + uSnout.z * .5, uSnout.y + uSnout.z * .84); }
  float nose(vec3 q) { vec3 d = (q - noseAt()) / uBead.x; d.y += abs(d.x) * .16; return (length(d / vec3(3.9, 2.9, 2.7)) - 1.) * 2.7 * uBead.x; }
  // Hair on end: locks of uneven length that lean backwards. s: along the body, w: around it.
  float lock(float s, float w, float size) {
    float k = floor(s / size), f = s / size - k, row = floor(w + .5);
    float tip = f < .7 ? f / .7 : (1. - f) / .3, tall = .55 + .45 * fract(sin(k * 12.98 + row * 4.1) * 43.7);
    return tip * tip * tall * (.55 + .45 * cos((w - row) * 6.283));
  }
  float map(vec3 p) {
    float torso = smin(smin(cap(p, 0), cap(p, 1), 9.), cap(p, 22), 12.);
    float legs = 1e3;
    for (int i = 0; i < 4; i++) {
      float l = smin(cap(p, 2 + i * 3), cap(p, 3 + i * 3), 5.);
      legs = smin(legs, smin(l, cap(p, 4 + i * 3), 5.), uMelt.y);
    }
    float tail = 1e3;
    for (int i = 14; i < 22; i++) tail = min(tail, cap(p, i));
    float fl = uFluff * 1.15;
    if (fl > 0.) {
      float fx = dot(p, uSide), fy = dot(p, uUp), fz = dot(p, uFwd);
      float w = sin(fx * .24 + fy * .11) * sin(fy * .21 - fx * .09 + fz * .13);
      torso -= fl * w; tail -= fl * 1.35 * w;
    }
    if (uMood.x > .02) {
      if (torso < 14.) { // only along the back
        vec3 a = uA[0].xyz, ba = uB[0].xyz - a; float l = length(ba), s = dot(p - a, ba) / max(l, 1.);
        vec3 o = p - a - ba * clamp(s / l, 0., 1.); float up = dot(o, uUp) / max(length(o), 1.);
        torso = (torso - uMood.x * smoothstep(.1, .75, up) * (1. + 8.5 * lock(60. - s, dot(o, uSide) / 9., 8.2)));
      }
      if (tail < 14.) {
        float best = 1e3, s = 0.; vec3 ax = vec3(1., 0., 0.);
        for (int i = 14; i < 22; i++) { float d = cap(p, i); if (d < best) { best = d; vec3 ba = uB[i].xyz - uA[i].xyz; float l = max(length(ba), .1); ax = ba / l; s = float(i - 14) * l + clamp(dot(p - uA[i].xyz, ax), 0., l); } }
        tail = (tail - uMood.x * (.8 + 7. * lock(s + 40., p.z / 8., 7.4)));
      }
    }
    vec3 q = uHeadInv * (p - uHead);
    float head = smin(round3(q), min(ear(q, uEarL), ear(q, uEarR)), uEarShape.w > 1.2 ? 2. : uEarFlat.x > 0. ? uEarFlat.z : 5.);
    if (fl > .15) head -= fl * .45 * (1. - smoothstep(-8., 2., q.y)) * (1. - smoothstep(4., 14., q.z)) * sin(q.y * .28 + q.z * .12);
    if (uSnout.z > .5) head = min(smin(head, snout(q), 6.), nose(q));
    return min(min(smin(torso, legs, uMelt.x), smin(torso, tail, uRump)), smin(torso, head, uMelt.z));
  }

  // Which part a surface point belongs to: 0 torso, 1 head, 2-5 legs, 6 tail.
  float part(vec3 p) {
    float best = min(min(cap(p, 0), cap(p, 1)), cap(p, 22)), id = 0.;
    vec3 q = uHeadInv * (p - uHead);
    float d = min(round3(q), min(ear(q, uEarL), ear(q, uEarR)));
    if (uSnout.z > .5) d = min(d, snout(q));
    if (d < best) { best = d; id = 1.; }
    for (int i = 2; i < 22; i++) {
      d = cap(p, i);
      if (d < best) { best = d; id = i < 14 ? float(2 + (i - 2) / 3) : 6.; }
    }
    return id;
  }

  // The rigid frame of one part, in view space: origin and three orthonormal axes.
  // The pick pass and the stroke code both call this, so a stroke stored in part coordinates lands
  // on the same spot of the same part from any angle, pose or turn.
  void frameOf(float id, out vec3 o, out vec3 X, out vec3 Y, out vec3 Z) {
    if (id < .5) { o = uA[0].xyz; X = uSide; Y = uUp; Z = uFwd; return; } // torso: the body's own axes
    if (id < 1.5) { // head: its own axes, so a stroke turns with the face
      o = uHead;
      X = vec3(uHeadInv[0][0], uHeadInv[1][0], uHeadInv[2][0]);
      Y = vec3(uHeadInv[0][1], uHeadInv[1][1], uHeadInv[2][1]);
      Z = vec3(uHeadInv[0][2], uHeadInv[1][2], uHeadInv[2][2]);
      return;
    }
    int i = id > 5.5 ? 14 : 2 + (int(id) - 2) * 3; // the upper bone of the leg, or the root of the tail
    o = uA[i].xyz;
    vec3 along = uB[i].xyz - o;
    Y = length(along) > 1e-3 ? normalize(along) : vec3(0., -1., 0.);
    vec3 r = cross(Y, uSide);
    Z = length(r) > 1e-3 ? normalize(r) : uFwd;
    X = cross(Z, Y);
  }
  // A floppy ear's skin turns about its skull-side root. Pick and paint use the neutral
  // earHang frame anchored at that root, so a mark placed on a swung ear stays on that part.
  // The falloff reaches zero outside the lobe; upright ears skip this map.
  float earStrokeW(vec3 q, vec3 root, vec3 tip, vec3 rest, out vec3 canon) {
    canon = q;
    vec3 v = tip - root;
    float len = length(v);
    if (len < 1e-4) return 0.;
    vec3 e = v / len, d = q - root;
    float along = dot(d, e), u = along / len, s = clamp(u, 0., 1.);
    float radius = mix(uEarShape.x, uEarShape.y, pow(max(s, 0.0001), max(uEarShape.z, 0.01)));
    float rn = length(d - e * (s * len)) / max(radius, 0.01);
    float w = (1. - smoothstep(1., 1.38, rn)) * smoothstep(-.18, .06, u) * (1. - smoothstep(1.04, 1.35, u));
    if (w <= 0.) return 0.;
    vec3 ex = normalize(vec3(1., 0., 0.) - e * e.x), ez = cross(e, ex);
    // Read the live material point on the ear, then lay that material fraction back
    // out along the neutral hanging axis. The rest axis is anchored at the same root.
    float lr = length(rest);
    vec3 r = lr > 1e-4 ? rest / lr : e;
    if (lr <= 1e-4) lr = len;
    vec3 rx = vec3(1., 0., 0.) - r * r.x;
    if (length(rx) < 1e-4) rx = vec3(0., 0., 1.) - r * r.z;
    rx = normalize(rx);
    vec3 rz = cross(r, rx);
    vec3 mapped = dot(d, ex) * rx + u * lr * r + dot(d, ez) * rz;
    canon = root + mapped;
    return w;
  }
  vec3 earStroke(vec3 q) {
    if (uEarFlat.x <= 0.) return q;
    vec3 rootL = vec3(uEarRoot.x, uEarRoot.yz), rootR = vec3(-uEarRoot.x, uEarRoot.yz);
    vec3 outL, outR;
    vec3 restL = vec3(uEarHang.x, uEarHang.yz), restR = vec3(-uEarHang.x, uEarHang.yz);
    float wL = earStrokeW(q, rootL, uEarL, restL, outL), wR = earStrokeW(q, rootR, uEarR, restR, outR);
    return mix(mix(q, outL, wL), outR, wR);
  }
  // Where a surface point sits in the frame of the part it belongs to.
  vec3 localOf(vec3 p, float id) {
    if (id < .5) {
      // Torso skin coordinates, not a rigid frame: angle lat around the body from the spine (0 = back,
      // +-pi/2 = the flanks, as in skinSpot) and position h from chest to rump, embedded on a fixed
      // reference cylinder. The body is squeezed differently when standing and sitting, so a rigid
      // frame lets strokes sink inside it; on the skin surface they stay on the same patch. Reference
      // constants keep distances in model units (a brush radius means the same arc of skin).
      vec3 a = uB[0].xyz, ba = uA[0].xyz - a;
      float h = dot(p - a, ba) / max(dot(ba, ba), 1.);
      vec3 o = p - a - ba * h;
      vec3 ax = ba * inversesqrt(max(dot(ba, ba), 1e-4));
      vec3 lx = normalize(uSide - ax * dot(uSide, ax));
      vec3 ly = cross(lx, ax);
      float lat = atan(dot(o, lx), dot(o, ly));
      return vec3(15. * sin(lat), (h - .5) * 26., 15. * cos(lat));
    }
    vec3 o, X, Y, Z;
    frameOf(id, o, X, Y, Z);
    vec3 d = p - o;
    vec3 q = vec3(dot(d, X), dot(d, Y), dot(d, Z));
    return id < 1.5 ? earStroke(q) : q;
  }

  // One orthographic ray into the cat. p: the surface point (only when it hit), gap: how close it came.
  bool march(vec2 v, out vec3 p, out float gap) {
    // Spikes are steeper than a distance may be, so the ray goes in smaller steps past them.
    float z = NEAR, best = 1e3, bestZ = 0., pace = uMood.x > .02 ? .5 : uFluff > .02 ? .72 : .82;
    bool hit = false;
    for (int i = 0; i < 96; i++) {
      float d = map(vec3(v, z));
      if (d < best) { best = d; bestZ = z; }
      if (d < .03) { hit = true; break; }
      z -= d * pace;
      if (z < FAR) break;
    }
    if (!hit && best < 9.) { // sharpen the closest approach
      float w = best * .6;
      for (int i = 0; i < 5; i++) {
        float a = map(vec3(v, bestZ + w)), b = map(vec3(v, bestZ - w));
        if (a < best) { best = a; bestZ += w; } else if (b < best) { best = b; bestZ -= w; }
        w *= .5;
      }
    }
    p = vec3(v, hit ? z : bestZ);
    gap = best;
    return hit;
  }
  `;

  // Pass 1: march one orthographic ray per pixel. For rays that miss, the smallest distance met
  // along the way is the 2D distance to the silhouette, which later gives the sticker border.
  const MARCH = GEO + `
  layout(location = 0) out vec4 outColor;
  layout(location = 1) out vec4 outGeo;

  float line(float d) { return clamp(.5 - d / uView.z, 0., 1.); }
  float inner(vec3 q, vec3 tip) { // the inside of a standing ear
    float side = sign(tip.x);
    vec3 pa = q - vec3(side * uEarRoot.x, uEarRoot.yz), ba = tip - vec3(side * uEarRoot.x, uEarRoot.yz);
    float len = length(ba), h = dot(pa, ba) / dot(ba, ba), r = mix(uEarShape.x, uEarShape.y, pow(clamp(h, 0., 1.), uEarShape.z));
    vec3 d = pa - ba * h, up = ba / len, fw = vec3(side * .3, 0., 1.); fw = normalize(fw - up * dot(fw, up));
    float a = abs(dot(d, cross(up, fw))), y = h * len, wide = r * .74, high = .8 * len;
    float tri = (a / wide + (y - .16 * len) / high - 1.) / length(vec2(1. / wide, 1. / high)); // two slanting sides
    return max(length(max(vec2(tri + 1.6, .2 * len - y + 1.6 - a * .22), 0.)) - 1.6 + min(max(tri + 1.6, .2 * len - y + 1.6 - a * .22), 0.), r * .2 - dot(d, fw));
  }
  float blob(vec2 v, vec2 at, vec2 size) { return (length((v - at) / size) - 1.) * min(size.x, size.y); }

  // The painted coat at this point.

  // Flat markings of the other coats. On the head: s in skull radii and t, the way around it (0 the face, 1.57 the side);
  // on the body: along it in units, around it in radii.
  vec3 markings(vec3 p, vec3 q, float id) {
    float ears = min(ear(q, uEarL), ear(q, uEarR));
    if (id == 1.) {
      vec3 s = q / uSkull; float x = abs(s.x), y = s.y, t = atan(x, s.z), U = uSkull.y * .8; bool isEar = uEarShape.z < .9 ? ears < 1.5 : ears < round3(q) - .4; // hanging ears lie on the head
      bool muzzle = uSnout.z > .5 && snout(q) < round3(q) - .2;
      if (uCoat == 4) { // dark in the middle of the face
        float d = length(vec2(s.x * .92, (s.y + .3) * .86));
        return mix(uFur, uStripe, isEar ? 1. : q.z > -4. ? line((d - .62) * 17.) : 0.);
      }
      if (uCoat == 5) { // shiba: pale cheeks, muzzle and two dots over the eyes
        if (isEar) return uFur;
        float low = max(s.y + .16 - .5 * smoothstep(.34, .95, x), (-2. - q.z) / 17. + .55 * s.y + .16), dots = blob(vec2(x, s.y), vec2(.33, .42), vec2(.13, .09)) + step(q.z, 0.);
        return mix(uFur, uPale, muzzle ? line((s.y - .02) * 17.) : line(min(low, dots) * 17.));
      }
      if (uCoat == 6) { // corgi: a blaze that widens into a white muzzle and chin, and two white brows
        if (isEar) return uFur;
        float blaze = x - .12 - .05 * smoothstep(.2, .8, y) - .62 * (1. - smoothstep(-.46, .2, y)), chin = y + .47 + .3 * smoothstep(.8, 1.4, t);
        vec2 b = vec2(x - .37, y - .3); b = vec2(b.x * .97 - b.y * .24, b.y * .97 + b.x * .24);
        return muzzle ? uPale : mix(uFur, uPale, line(min(min(max(blaze, -s.z), chin), blob(b, vec2(0.), vec2(.15, .1)) + step(q.z, 0.)) * U));
      }
      if (uCoat == 7) { // husky: a white heart of a face under a dark cap
        if (isEar) return uFur;
        float heart = mix(-.1, .37, smoothstep(.02, .3, t)) - .62 * smoothstep(.62, 1.35, t);
        float brow = blob(vec2(x, y), vec2(.36, .5), vec2(.13, .085)) + step(q.z, 0.);
        return muzzle ? mix(uFur, uPale, line(max(y + .14, .0) * U - x * 26. + 1.)) : mix(uFur, uPale, line(min(y - heart, brow) * U));
      }
      if (uCoat == 8) { // golden: paler towards the muzzle and the chin
        if (isEar) return uStripe;
        return mix(uFur, uPale, muzzle ? 1. : (1. - smoothstep(-.12, .12, y + .3 * smoothstep(.45, 1.15, t) + .12)));
      }
      if (uCoat == 12) return mix(uFur, uPale, isEar ? .5 : (1. - smoothstep(-.95, -.45, y)) * .9);
      return uFur;
    }
    if (id == 6.) {
      float best = 1e3, at = 0.;
      for (int i = 14; i < 22; i++) { float d = cap(p, i); if (d < best) { best = d; vec3 ba = uB[i].xyz - uA[i].xyz; at = (float(i - 14) + clamp(dot(p - uA[i].xyz, ba) / max(dot(ba, ba), .01), 0., 1.)) / 8.; } }
      if (uCoat == 4) return uStripe;
      if (uCoat == 5 || uCoat == 7) return mix(uFur, uPale, smoothstep(.62, .64, at));
      if (uCoat == 6) return uFur;
      if (uCoat == 8) return mix(uFur, uPale, smoothstep(.35, .95, at));
      if (uCoat == 12) return mix(uFur, uPale, smoothstep(.5, 1., at) * .8);
      return uFur;
    }
    if (id > 1.) {
      int leg = 2 + (int(id) - 2) * 3; bool front = id < 3.5;
      float high = cap(p, leg) - min(cap(p, leg + 1), cap(p, leg + 2)); // above 0: below the elbow
      float foot = cap(p, leg + 2) - min(cap(p, leg), cap(p, leg + 1));
      if (uCoat == 4) return mix(uFur, uStripe, line(1. - high));
      if (uCoat == 5) return mix(uFur, uPale, line(foot + 1.4));
      if (uCoat == 6 || uCoat == 7) return front ? uPale : mix(uFur, uPale, line(-high + 1.));
      if (uCoat == 8) return mix(uFur, uPale, smoothstep(2., -3., foot) * .8);
      return uFur;
    }
    vec3 a = uA[0].xyz, ba = uB[0].xyz - a; float len = length(ba), s = dot(p - a, ba) / max(len, .1);
    vec3 o = p - a - ba * clamp(s / max(len, .1), 0., 1.); float r = mix(uA[0].w, uB[0].w, clamp(s / max(len, .1), 0., 1.)), up = dot(o, uUp) / r, side = dot(o, uSide) / r;
    float chest = dot(p - uB[0].xyz, uFwd) / uB[0].w;
    if (uCoat == 5) return mix(uFur, uPale, max(line((up + .72) * r), smoothstep(.58, .64, chest) * line((up - .3) * r)));
    if (uCoat == 6) return mix(uFur, uPale, max(line((up + .42) * r), line((.34 - chest + .3 * max(up, 0.)) * uB[0].w)));
    if (uCoat == 7) return mix(uFur, uPale, max(line((up + .3) * r), line((.42 - chest + .5 * max(up, 0.)) * uB[0].w)));
    if (uCoat == 8) return mix(uFur, uPale, max((1. - smoothstep(-.7, -.3, up)), smoothstep(.3, .75, chest) * (1. - smoothstep(.3, .9, up))));
    if (uCoat == 12) return mix(uFur, uPale, (1. - smoothstep(-.8, .1, up)) * .9);
    return uFur;
  }

  // The ginger's: uTabby says which: 1 brow, 2 back, 4 tail, 8 muzzle, 16 belly and feet, 32 nose.
  bool has(int bit) { return (uTabby & bit) > 0; }
  vec3 tabby(vec3 p, vec3 q, float id) {
    if (id == 1.) {
      vec3 s = q / uSkull;
      if (has(8) && q.z > 0. && min(length(vec2((abs(s.x) - .16) / .27, (s.y + .55) / .27)), 9.) < 1.) return uPale;
      if (has(1) && s.y > .42 && q.z > -7. && min(ear(q, uEarL), ear(q, uEarR)) > 1.2) {
        float x = abs(q.x), top = smoothstep(.42, .68, s.y);
        if (x < 1.5 * top || abs(x - 5.6) < 1.4 * top * step(.5, s.y)) return uStripe;
      }
      return uFur;
    }
    if (id == 6.) {
      if (!has(4)) return uFur;
      float best = 1e3; int k = 14;
      for (int i = 14; i < 22; i++) { float d = cap(p, i); if (d < best) { best = d; k = i; } }
      return k == 17 || k == 19 || k == 21 ? uStripe : uFur;
    }
    if (id > 1.) {
      int leg = 2 + (int(id) - 2) * 3;
      return has(16) && cap(p, leg + 2) < min(cap(p, leg), cap(p, leg + 1)) - .6 ? uPale : uFur;
    }
    vec3 a = uA[0].xyz, ba = uB[0].xyz - a;
    float len = length(ba), h = dot(p - a, ba) / max(dot(ba, ba), 1e-4), r = mix(uA[0].w, uB[0].w, clamp(h, 0., 1.));
    vec3 out3 = p - a - ba * clamp(h, 0., 1.);
    float up = dot(out3, uUp) / r;
    if (has(16) && dot(p - uB[0].xyz, uFwd) > uB[0].w * .62 && up < .3) return uPale;
    if (!has(2)) return uFur;
    if (uStripes <= .01) return uFur;
    float along = h * len; // three bars over the back
    for (int i = 0; i < 3; i++) if (abs(along - (float(i) * 9.5 - 5.)) < 2.1 * uStripes * smoothstep(.28, .8, up)) return uStripe;
    return uFur;
  }

  // Original cat markings (uCoat 20..27): attached to head / body / leg / tail frames so they move with the cat.
  // uFur = fur, uAccent = accent, uIris = eye colour, uThird = secondary/dark shade, uPale = pale cream/white.
  bool decal(vec3 q, float az, float el, out vec2 e);
  float stripeBand(float wave, float s) { // wave in [-1,1], s in [0,2]; s=0 paints nothing
    float w = mix(1.06, .18, clamp(s * .625, 0., 1.));
    return line((w - wave) * 14.) * clamp(s * 5., 0., 1.);
  }
  float segD(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.);
    return length(pa - ba * h);
  }
  float blobs(vec3 v) {
    return sin(v.x * 1.7 + .4) * cos(v.y * 1.4 - .7) * .62
         + sin(v.y * 1.9 + v.z * 1.3 + 1.1) * .48
         + cos(v.z * 1.6 - v.x * 1.2 - .5) * .42;
  }
  float tailPos(vec3 p) {
    float best = 1e3, at = 0.;
    for (int i = 14; i < 22; i++) {
      float d = cap(p, i);
      if (d < best) { best = d; vec3 ba = uB[i].xyz - uA[i].xyz; at = (float(i - 14) + clamp(dot(p - uA[i].xyz, ba) / max(dot(ba, ba), .01), 0., 1.)) / 8.; }
    }
    return at;
  }
  // Exact integer hash (PCG-style) of integer seed s (0..65535) and channel k: uncorrelated, deterministic, never frame-random.
  float hashSeed(float s, float k) {
    uint h = (uint(s) * 1664525u) ^ (uint(k) * 747796405u + 2891336453u);
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    h = (h >> 22u) ^ h;
    return float(h >> 8u) * (1.0 / 16777216.0);
  }
  // Smooth rounded organic blob distance (1 at contour) with gentle bean-like wobble and no sharp corners.
  float blobDist(vec2 uv, vec2 c, vec2 r, float ph) {
    vec2 d = (uv - c) / r, q = d / max(length(d), .25);
    float wob = .1 * sin(q.x * 3.1 + q.y * 2.2 + ph * 6.2831853) + .07 * cos(q.x * 2.4 - q.y * 3.6 + ph * 9.42);
    return length(d) + wob;
  }
  // Smooth rounded 3D ellipsoid blob distance (1 at contour) in continuous world-space units: no seams, no clamp planes.
// White halo around both circle eyes in decal units: patches never touch or crowd the eyes, at any ring size.
  float eyeClearMask(vec3 q) {
    vec2 e; float m = 1.;
    if (decal(q, -uEyeAt.x + uEye.y, uEyeAt.y + uEye.z, e)) m = min(m, smoothstep(9.5, 11.5, length(e)));
    if (decal(q,  uEyeAt.x + uEye.y, uEyeAt.y + uEye.z, e)) m = min(m, smoothstep(9.5, 11.5, length(e)));
    return m;
  }
  // Two head blotch distance fields (primary, secondary) on the forehead / crown / ear bases.
  // Pure smooth function of head position (no isEar hard cut): contours wrap smoothly over ears, never straight cuts.
  float bodyBlobD(vec3 b, vec2 c, vec2 r, float ph, float cz) {
    vec2 d = (b.xy - c) / r;
    float wob = .085 * sin(b.x * 5.3 + b.y * 3.7 + ph * 19.) + .055 * cos(b.y * 6.1 - b.x * 2.9 + ph * 31.);
    return length(vec3(d.x, d.y, (b.z - cz) * .42)) + wob;
  }
  vec2 headBlobDists(vec3 q, float salt) {
    vec3 s = q / uSkull;
    vec2 uv = vec2(s.x, s.y);
    float h1 = hashSeed(uSeed, salt + 1.), h2 = hashSeed(uSeed, salt + 2.), h3 = hashSeed(uSeed, salt + 3.), h4 = hashSeed(uSeed, salt + 4.);
    float sideA = h1 < .5 ? -1. : 1.;
    vec2 c1 = vec2(sideA * mix(.24, .78, h2), mix(.28, .88, h3)); // big patch wrapping one ear & side of crown
    vec2 r1 = vec2(mix(.5, .8, h4), mix(.42, .66, fract(h2 * 5.31 + h4)));
    float h5 = hashSeed(uSeed, salt + 5.), h6 = hashSeed(uSeed, salt + 6.), h7 = hashSeed(uSeed, salt + 7.), h8 = hashSeed(uSeed, salt + 8.);
    float sideB = h8 < .5 ? -1. : 1.; // independent side for second blob (no mirror symmetry)
    vec2 c2 = vec2(sideB * mix(.16, .9, h5), mix(.2, .86, h6));
    vec2 r2 = vec2(mix(.3, .56, h7), mix(.3, .5, fract(h6 * 3.77 + h5)));
    return vec2(blobDist(uv, c1, r1, h3), blobDist(uv, c2, r2, h7));
  }
  // Coverage of one round patch on the trunk's own skin: ang is the angle around the body from the
  // spine (0 = back, +-pi/2 = the two flanks), t the position from chest (0) to rump (1), and ra/rl are
  // half-sizes in model units (arc along the skin, and length along the spine). Placing patches here
  // puts them on the surface itself, so they can never sink inside the body or wrap to the far side.
  float skinSpot(vec3 p, float ang, float t, float ra, float rl, float ph, out float latOut) {
    vec3 a = uB[0].xyz, ba = uA[0].xyz - a; // chest end -> rump end
    float len = length(ba), h = dot(p - a, ba) / max(dot(ba, ba), 1.);
    vec3 o = p - a - ba * h;
    float girth = max(length(vec2(dot(o, uSide), dot(o, uUp))), 4.), lat = atan(dot(o, uSide), dot(o, uUp));
    latOut = lat;
    float da = atan(sin(lat - ang), cos(lat - ang)); // shortest angle around the body
    vec2 d = vec2(da * girth, (h - t) * len) / vec2(ra, rl); // model units on the skin
    return 1. - smoothstep(.86, 1.04, length(d) + .05 * sin(d.x * 2.3 + ph) + .04 * cos(d.y * 2.9 - ph));
  }
  // The fixed standard cow and calico (C.standard === true): one hand-placed pattern that never
  // depends on uSeed, and so never changes from cat to cat or between machines. White legs and belly,
  // rounded patches, and one crown patch that stays clear of both eyes and of the muzzle. Old seeds
  // below are left untouched for coats saved before.
  vec3 standardCoat(vec3 p, vec3 q, float id, bool isCow) {
    if (id > 5.5) { // tail: plain with one dark end (calico adds a short orange band above it)
      float t = tailPos(p);
      return isCow ? mix(uFur, uAccent, smoothstep(.72, .8, t)) : mix(mix(uFur, uAccent, smoothstep(.5, .58, t)), uThird, smoothstep(.78, .86, t));
    }
    if (id > 1.5) return uFur; // four legs and paws left white
    if (id == 1.) { // one round 3D patch on the crown on one side: a 3D ball, so a side view never shows two
      vec3 s = q / uSkull; // q.z forward (toward the face)
      float sy = s.y;
      vec3 d = (s - vec3(isCow ? -.36 : .36, .56, .58)) / vec3(.46, .38, .46);
      float m = (1. - smoothstep(.88, 1.04, length(d))) * eyeClearMask(q) * smoothstep(.08, .2, sy);
      return mix(uFur, uAccent, m); // black on the cow, orange on the calico (uAccent of each)
    }
    // Flank patches sit between 56 and 89 degrees from the spine and between chest and rump, so the
    // belly and the neck stay white (no scarf). The trunk is only ~26 units from chest to rump, so
    // two patches on the same flank are separated by angle as well as position and never merge.
    float lat, w;
    if (isCow) {
      float a = skinSpot(p, 1.15, .34, 5.2, 5.6, .7, lat); a *= 1. - smoothstep(2.05, 2.35, abs(lat));
      float b = skinSpot(p, 1.62, .78, 4.8, 5.2, 2.4, lat); b *= 1. - smoothstep(2.05, 2.35, abs(lat));
      float c = skinSpot(p, -1.62, .34, 4.8, 5.2, 4.1, lat); c *= 1. - smoothstep(2.05, 2.35, abs(lat));
      float d = skinSpot(p, -1.15, .78, 5.2, 5.6, 5.2, lat); d *= 1. - smoothstep(2.05, 2.35, abs(lat));
      return mix(uFur, uAccent, max(max(a, b), max(c, d))); // uAccent is the cow's black
    }
    // calico: one orange and one dark patch on each flank, staggered in angle and position, with white between
    float o1 = skinSpot(p, 1.15, .35, 5.4, 5.8, 1.3, lat); o1 *= 1. - smoothstep(2.05, 2.35, abs(lat));
    float d1 = skinSpot(p, 1.64, .77, 5., 5.4, 3.6, lat); d1 *= 1. - smoothstep(2.05, 2.35, abs(lat));
    float d2 = skinSpot(p, -1.15, .35, 5., 5.4, 2.2, lat); d2 *= 1. - smoothstep(2.05, 2.35, abs(lat));
    float o2 = skinSpot(p, -1.64, .77, 5.4, 5.8, 4.7, lat); o2 *= 1. - smoothstep(2.05, 2.35, abs(lat));
    float mo = max(o1, o2), md = max(d1, d2);
    vec3 col = mix(uFur, uAccent, mo); // orange
    return mix(col, uThird, md * (1. - mo)); // dark, never painted over orange
  }
  // Paint on top of the coat colour at p. Marks live in the local frame of the part they belong to
  // (the same frame pick() reports), so a stroke stays on its spot of the body through any turn or
  // pose. Strokes only ever replace surface colour; eyes, blush and mouth are drawn over them below.
  ivec2 paintMarkAt(int i) {
    int row = i / 128;
    return ivec2((i - row * 128) * 2, row);
  }
  // Marks are binned into 32-unit cells of their part's local space, with the anti-alias margin included
  // on the CPU. Each cell's list is newest-first, so dense overlap can stop as soon as coverage is opaque.
  // Reverse-order compositing is algebraically identical to the old forward mix sequence (erase targets
  // the base colour), so paint order and erase semantics stay exact without scanning unrelated marks.
  vec3 paintOn(vec3 p, float id, vec3 col) {
    if (uPaintCount <= 0) return col;
    vec3 base = col, lp = localOf(p, id);
    float aa = uView.z * 1.5;
    vec3 c3 = clamp(floor((lp + 256.) / 32.), 0., 15.);
    int partId = clamp(int(id + .5), 0, 6);
    int cell = partId * 4096 + int(c3.z) * 256 + int(c3.y) * 16 + int(c3.x);
    int link = int(texelFetch(uPaintHeads, ivec2(cell - (cell / 256) * 256, cell / 256), 0).x + .5) - 1;
    float weight = 1., baseAmt = 0.;
    vec3 lit = vec3(0.);
    while (link >= 0) {
      vec4 l = texelFetch(uPaintLinks, ivec2(link - (link / 1024) * 1024, link / 1024), 0);
      int mi = int(l.x + .5);
      ivec2 at = paintMarkAt(mi);
      vec4 m = texelFetch(uMarks, at, 0);
      vec4 c = texelFetch(uMarks, at + ivec2(1, 0), 0);
      float d = length(lp - m.yzw) - abs(c.w);
      float cov = 1. - smoothstep(-aa, aa, d);
      if (c.w < 0.) {
        baseAmt += cov * weight; // negative radius = mix back to the base, not to older paint
        weight *= 1. - cov;
      } else {
        lit += c.rgb * (cov * weight);
        weight *= 1. - cov;
      }
      if (weight <= 1e-5) break; // fully covered by a newer mark: older marks cannot show through
      link = int(l.y + .5) - 1;
    }
    return lit + base * (weight + baseAmt);
  }
  vec3 catMarkings(vec3 p, vec3 q, float id) {
    vec3 s = q / uSkull;
    float x = abs(s.x), y = s.y;
    float ears = min(ear(q, uEarL), ear(q, uEarR));
    bool isEar = ears < round3(q) - .4;
    vec3 a0 = uA[0].xyz, ba0 = uB[0].xyz - a0;
    float len0 = max(length(ba0), 1.), h0 = clamp(dot(p - a0, ba0) / max(dot(ba0, ba0), 1.), 0., 1.);
    vec3 o0 = p - a0 - ba0 * h0;
    float r0 = max(mix(uA[0].w, uB[0].w, h0), 1.);
    float up = dot(o0, uUp) / r0, side = dot(o0, uSide) / r0;
    vec3 bp = vec3(dot(p - a0, uSide), dot(p - a0, uUp), dot(p - a0, uFwd));
    float chest = dot(p - uB[0].xyz, uFwd) / max(uB[0].w, 1.);
    float along = h0 * len0, str = clamp(uStripes, 0., 2.);

    if (uCoat == 28) { // custom black / solid cat: fur with gentle accent depth on back, ears and tail
      if (id == 6.) return mix(uFur, uAccent, smoothstep(.4, 1., tailPos(p)) * .5);
      if (id == 1.) return isEar ? mix(uFur, uAccent, .6) : uFur;
      return mix(uFur, uAccent, smoothstep(.45, 1., up) * .22);
    }

    if (uCoat == 20) { // white cat: pure coat, soft accent on inner ear rim / tail tip
      if (id == 6.) return mix(uFur, uAccent, smoothstep(.8, .95, tailPos(p)) * .85);
      if (id == 1.) return isEar ? mix(uFur, uAccent, .38) : uFur;
      return uFur;
    }

    if (uCoat == 21 || uCoat == 22) { // cow cat & calico: continuous 3D organic islands, clean white belly/socks, clear eye halos
      if (uStandard > .5) return standardCoat(p, q, id, uCoat == 21); // the fixed standard look comes first, ahead of any seed
      bool isCow = uCoat == 21;
      float sizeScale = isCow ? (.78 + .24 * str) : (.8 + .22 * str);
      // Orthonormal torso frame: eX lateral, eY dorsal, eZ along spine (origin at torso midpoint)
      vec3 cMid = (uA[0].xyz + uB[0].xyz + uA[1].xyz + uB[1].xyz) * 0.25;
      float rT = max(uA[0].w * 0.9, 6.);
      vec3 rel = p - cMid;
      vec3 b = vec3(dot(rel, uSide) / rT, dot(rel, uUp) / rT, dot(rel, uFwd) / rT); // cat-local body coords around torso center, scaled by torso radius
      // Clean white paw socks only near the ankle (toes/paws ~ legDown<5.2), shoulders & upper legs take patches
      float bodyW = 1.;
      if (id > 1.5 && id < 5.5) {
        int legB = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[legB + 2].xyz, uUp);
        bodyW = smoothstep(4.6, 8.4, legDown);
      }
      float bellyW = smoothstep(-1.02, -.88, b.y); // clean white lower belly
      if (id == 6. || id > 5.5) { // tail
        if (isCow) return uAccent; // clean solid dark tail
        float tipAt = mix(.5, .78, hashSeed(uSeed, 65.));
        return mix(uAccent, uThird, smoothstep(tipAt - .06, tipAt + .06, tailPos(p)));
      }
      if (id == 1.) { // head patches (evaluated before body return)
        if (isCow) {
          vec2 hd = headBlobDists(q, 100.);
          float hdM = 1. - smoothstep(.94, 1.06, smin(hd.x, hd.y, .3));
          return mix(uFur, uAccent, hdM * eyeClearMask(q) * smoothstep(-.26, -.08, s.y));
        }
        vec2 ho = headBlobDists(q, 200.), hd2 = headBlobDists(q, 300.);
        float dHo = smin(ho.x, ho.y, .26), dHd = smin(hd2.x, hd2.y, .26);
        float cov = 1. - smoothstep(.94, 1.06, min(dHo, dHd));
        float oMix = 1. - smoothstep(-.08, .08, dHo - dHd);
        return mix(uFur, mix(uThird, uAccent, oMix), cov * eyeClearMask(q) * smoothstep(-.26, -.08, s.y));
      }
      if (isCow) { // quadrant-jittered 4-blob layout so both flanks & chest always carry patches, layout varies by seed
        float mir = hashSeed(uSeed, 10.) < .5 ? -1. : 1.;
        float k1 = hashSeed(uSeed, 16.), k2 = hashSeed(uSeed, 20.), k3 = hashSeed(uSeed, 24.), k4 = hashSeed(uSeed, 30.);
        vec2 c1 = vec2(mir * (-mix(.05, .62, hashSeed(uSeed, 14.))), mix(.12, .78, hashSeed(uSeed, 15.)));
        vec2 c2 = vec2(mir * mix(.08, .68, hashSeed(uSeed, 18.)), mix(.08, .76, hashSeed(uSeed, 19.)));
        vec2 c3 = vec2(mir * (-mix(.04, .64, hashSeed(uSeed, 22.))), mix(-.62, .04, hashSeed(uSeed, 23.)));
        vec2 c4 = vec2(mir * mix(.08, .66, hashSeed(uSeed, 34.)), mix(-.6, .04, hashSeed(uSeed, 35.)));
        vec2 r1 = vec2(mix(.48, .7, k1), mix(.44, .62, fract(k1 * 7.13))) * sizeScale;
        vec2 r2 = vec2(mix(.46, .68, k2), mix(.42, .6, fract(k2 * 5.71))) * sizeScale;
        vec2 r3 = vec2(mix(.46, .68, k3), mix(.4, .58, fract(k3 * 3.97))) * sizeScale;
        vec2 r4 = vec2(mix(.46, .66, k4), mix(.4, .58, fract(k4 * 2.39))) * sizeScale;
        float bd = smin(smin(bodyBlobD(b, c1, r1, hashSeed(uSeed, 26.), mix(.55, .9, k1)), bodyBlobD(b, c2, r2, hashSeed(uSeed, 27.), mix(.55, .9, k2)), .18),
                        smin(bodyBlobD(b, c3, r3, hashSeed(uSeed, 28.), mix(.5, .85, k3)), bodyBlobD(b, c4, r4, hashSeed(uSeed, 37.), mix(.5, .85, k4)), .18), .18);
        float m = (1. - smoothstep(.94, 1.06, bd)) * bellyW * bodyW;
        return mix(uFur, uAccent, m);
      }
      float ok1 = hashSeed(uSeed, 47.), ok2 = hashSeed(uSeed, 51.), dk1 = hashSeed(uSeed, 55.), dk2 = hashSeed(uSeed, 59.);
      float mirC = hashSeed(uSeed, 40.) < .5 ? -1. : 1.;
      float sw = hashSeed(uSeed, 39.) < .5 ? -1. : 1.;
      vec2 oc1 = vec2(mirC * sw * (-mix(.06, .6, hashSeed(uSeed, 45.))), mix(.12, .8, hashSeed(uSeed, 46.)));
      vec2 oc2 = vec2(mirC * (-sw) * mix(.08, .62, hashSeed(uSeed, 49.)), mix(-.52, .04, hashSeed(uSeed, 50.)));
      vec2 dc1 = vec2(mirC * (-sw) * (-mix(.04, .58, hashSeed(uSeed, 53.))), mix(-.48, .06, hashSeed(uSeed, 54.)));
      vec2 dc2 = vec2(mirC * sw * mix(.06, .66, hashSeed(uSeed, 57.)), mix(.08, .78, hashSeed(uSeed, 58.)));
      vec2 or1 = vec2(mix(.44, .66, ok1), mix(.4, .58, fract(ok1 * 7.13))) * sizeScale;
      vec2 or2 = vec2(mix(.42, .64, ok2), mix(.38, .56, fract(ok2 * 5.71))) * sizeScale;
      vec2 dr1 = vec2(mix(.44, .66, dk1), mix(.4, .58, fract(dk1 * 3.97))) * sizeScale;
      vec2 dr2 = vec2(mix(.42, .64, dk2), mix(.38, .56, fract(dk2 * 2.39))) * sizeScale;
      float dO = smin(bodyBlobD(b, oc1, or1, hashSeed(uSeed, 61.), mix(.55, .9, ok1)), bodyBlobD(b, oc2, or2, hashSeed(uSeed, 62.), mix(.55, .9, ok2)), .14);
      float dD = smin(bodyBlobD(b, dc1, dr1, hashSeed(uSeed, 63.), mix(.55, .9, dk1)), bodyBlobD(b, dc2, dr2, hashSeed(uSeed, 64.), mix(.55, .9, dk2)), .14);
      float cov = 1. - smoothstep(.94, 1.06, min(dO, dD));
      float oMix = 1. - smoothstep(-.08, .08, dO - dD);
      float bodyM = cov * bellyW * bodyW;
      return mix(uFur, mix(uThird, uAccent, oMix), bodyM);
    }

    if (uCoat == 23) { // Chinese lihua tabby: brown agouti, fishbone bars, M on brow, ringed tail
      if (id == 6.) {
        float at = tailPos(p);
        float dark = max(stripeBand(sin(at * 44.), str), line((.88 - at) * 40.));
        return mix(uFur, uAccent, dark);
      }
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        vec3 lc = mix(uFur, uPale, line(legDown - 5.2)); // pale toes
        float bars = stripeBand(sin(legDown * 1.05 + .6), str) * smoothstep(4.8, 6.4, legDown);
        return mix(lc, uAccent, bars);
      }
      if (id == 1.) {
        if (isEar) return mix(uFur, uAccent, .42);
        vec3 col = mix(uFur, uPale, (1. - smoothstep(-.62, -.24, y)) * .9);
        if (s.z > .12) {
          vec2 mp = vec2(s.x, y);
          float md = min(min(segD(mp, vec2(-.43, .36), vec2(-.26, .63)), segD(mp, vec2(-.26, .63), vec2(0., .42))),
                         min(segD(mp, vec2(0., .42), vec2(.26, .63)), segD(mp, vec2(.26, .63), vec2(.43, .36))));
          float m = line((md * 17.) - 1.25) * smoothstep(.12, .35, s.z) * step(.01, str);
          col = mix(col, uAccent, m);
        }
        float cheek = min(abs(y + .27 + .2 * (x - .4)), abs(y + .43 + .14 * (x - .4))) * 17.;
        float cm = line(cheek - .9) * smoothstep(.3, .44, x) * (1. - smoothstep(.72, .88, x)) * smoothstep(-.1, .3, s.z) * step(.01, str);
        return mix(col, uAccent, cm);
      }
      vec3 col = mix(uFur, uPale, (1. - smoothstep(-.95, -.62, up)) * (1. - smoothstep(.2, .8, chest)));
      float w = sin(along * .95 + side * side * 3.2 + up * 1.4);
      float bars = stripeBand(w, str) * smoothstep(-.15, .25, up) * (1. - smoothstep(.8, .97, h0)) * smoothstep(0., .12, h0);
      float dorsal = line((abs(side) - .13) * 10.) * smoothstep(.72, .92, up) * step(.01, str);
      return mix(col, uAccent, max(bars, dorsal));
    }

    if (uCoat == 24) { // blue cat: dense plush blue-grey with subtle back/paw depth
      vec3 lightBlue = mix(uFur, vec3(1.), .14);
      if (id == 6.) return mix(uFur, uAccent, smoothstep(.35, 1., tailPos(p)) * .32);
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        return mix(uFur, uAccent, line(legDown - 8.) * .18);
      }
      if (id == 1.) {
        if (isEar) return mix(uFur, uAccent, .5);
        return mix(uFur, lightBlue, (1. - smoothstep(-.65, -.25, y)) * smoothstep(.2, .8, s.z));
      }
      return mix(uFur, uAccent, smoothstep(.25, .95, up) * .38);
    }

    if (uCoat == 25) { // ragdoll: cream coat, seal ears/mask/tail, white blaze and mittens, blue eyes
      if (id == 6.) return mix(uFur, uAccent, line((.1 - tailPos(p)) * 30.));
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        vec3 lc = mix(uFur, uAccent, line(legDown - 10.) * .38);
        return mix(lc, uPale, line(legDown - 5.2)); // white mittens
      }
      if (id == 1.) {
        if (isEar) return uAccent;
        float dEye = (length((vec2(x, y) - vec2(.36, .09)) / vec2(.31, .36)) - 1.) * 16.;
        float dBrow = (length((vec2(x, y) - vec2(.46, .3)) / vec2(.26, .3)) - 1.) * 16.;
        float colA = line(min(dEye, dBrow));
        vec3 col = mix(uFur, uAccent, colA * smoothstep(-.05, .35, s.z));
        float dBlaze = max((x - .14 + .02 * y) * 20., (.08 - s.z) * 25.);
        float dMuz = max((y + .43 - .1 * x) * 18., (.0 - s.z) * 20.);
        return mix(col, uPale, max(line(dBlaze), line(dMuz)));
      }
      return mix(uFur, uAccent, smoothstep(.3, 1., up) * (1. - smoothstep(.1, .8, chest)) * .14);
    }

    if (uCoat == 26) { // siamese: slim fawn body, dark seal ears, oval face mask, stockings and tail
      if (id == 6.) return mix(uFur, uAccent, line((.08 - tailPos(p)) * 34.));
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        return mix(uFur, uAccent, line(legDown - 15.));
      }
      if (id == 1.) {
        if (isEar) return uAccent;
        float dMask = (length(vec2(s.x / .62, (y + .09) / .64)) - 1.) * 16.;
        float dLink = segD(vec2(s.x, y), vec2(.48, .34), vec2(.75, .62)) * 16.;
        return mix(uFur, uAccent, max(line(dMask), line(dLink)) * smoothstep(-.15, .25, s.z));
      }
      return mix(uFur, uPale, (1. - smoothstep(-.85, -.05, up)) * .55);
    }

    if (uCoat == 30) { // golden retriever: warm gold, deep-gold dropped ears, pale muzzle/chest
      if (id == 6.) return mix(uFur, uPale, smoothstep(.7, 1., tailPos(p)) * .38);
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        return mix(uFur, uPale, (1. - smoothstep(3.8, 6.6, legDown)) * .58);
      }
      if (id == 1.) {
        if (isEar) return mix(uFur, uAccent, .92);
        float muzzle = uSnout.z > .5 ? smoothstep(-.15, 1.3, round3(q) - snout(q)) : 0.;
        return mix(uFur, uPale, muzzle * .88);
      }
      float bib = smoothstep(.24, .82, chest) * (1. - smoothstep(-.08, .5, up));
      return mix(uFur, uPale, bib * .9);
    }

    if (uCoat == 31) { // dachshund: chocolate, dark ears, caramel brows and paws
      if (id == 6.) return mix(uFur, uThird, smoothstep(.5, 1., tailPos(p)) * .28);
      if (id > 1.) {
        int leg = 2 + (int(id) - 2) * 3;
        float legDown = dot(p - uA[leg + 2].xyz, uUp);
        return mix(uFur, uAccent, 1. - smoothstep(4.6, 7.2, legDown));
      }
      if (id == 1.) {
        if (isEar) return uThird * .84;
        float brow = length((vec2(x, y) - vec2(.35, .275)) / vec2(.175, .1));
        float tan = (1. - smoothstep(.72, 1.12, brow)) * smoothstep(.04, .22, s.z);
        return mix(uFur, uAccent, tan * .95);
      }
      return mix(uFur, uThird, smoothstep(.55, 1., up) * (1. - smoothstep(.1, .45, chest)) * .16);
    }

    if (uCoat == 32) { // beagle: white, warm tan head and ears, black saddle, white tail tip
      if (id == 6.) {
        float tip = smoothstep(.68, .86, tailPos(p));
        return mix(mix(uThird, uAccent, .16), uFur, tip);
      }
      if (id > 1.) return uFur;
      if (id == 1.) {
        if (isEar) return uAccent;
        float muzzle = uSnout.z > .5 ? smoothstep(-.1, 1.3, round3(q) - snout(q)) : 0.;
        float beaglePatch = length((vec2(x, y) - vec2(.38, .19)) / vec2(.3, .4));
        float tan = (1. - smoothstep(.72, 1.1, beaglePatch)) * smoothstep(.055, .18, x)
                  * smoothstep(-.18, .08, s.z) * (1. - muzzle);
        return mix(uFur, uAccent, tan * .96);
      }
      float wavy = up + .06 * sin(along * .22 + side * .35);
      float saddle = smoothstep(.24, .62, wavy) * smoothstep(-.08, .14, h0)
                   * (1. - smoothstep(.76, .96, h0));
      return mix(uFur, uThird, saddle);
    }

    // uCoat == 27: orange-white bicolour — ginger tabby back/head, white blaze, bib and socks, white tail tip
    if (id == 6.) {
      float at = tailPos(p);
      float rings = stripeBand(sin(at * 38.), str);
      vec3 tc = mix(uFur, uThird, rings * .85);
      return mix(tc, uAccent, line((.8 - at) * 32.));
    }
    if (id > 1.) {
      int leg = 2 + (int(id) - 2) * 3;
      float legDown = dot(p - uA[leg + 2].xyz, uUp);
      float bars = stripeBand(sin(legDown * 1.1), str) * smoothstep(7., 11., legDown);
      vec3 lc = mix(uFur, uThird, bars * .75);
      return mix(lc, uAccent, line(legDown - 8.5));
    }
    if (id == 1.) {
      vec3 col = isEar ? mix(uFur, uThird, .25) : uFur;
      float dBlaze = max((x - .11) * 20., (y - .2) * 16.);
      float dMuz = (y + .4 - .1 * x) * 18.;
      float white = max(line(max(dBlaze, (.1 - s.z) * 22.)), line(dMuz));
      col = mix(col, uAccent, white);
      if (!isEar && s.z > .15) {
        vec2 mp = vec2(s.x, y);
        float md = min(min(segD(mp, vec2(-.43, .4), vec2(-.25, .66)), segD(mp, vec2(-.25, .66), vec2(0., .47))),
                       min(segD(mp, vec2(0., .47), vec2(.25, .66)), segD(mp, vec2(.25, .66), vec2(.43, .4))));
        float m = line((md * 17.) - 1.15) * smoothstep(.15, .38, s.z) * (1. - white) * step(.01, str);
        col = mix(col, uThird, m);
      }
      return col;
    }
    float bellyLine = mix(-.42, .38, smoothstep(.3, .95, chest));
    float white = line((up - bellyLine) * r0);
    float bars = stripeBand(sin(along * .95 + side * side * 3.), str)
               * smoothstep(-.2, .25, up) * (1. - white);
    return mix(mix(uFur, uThird, bars), uAccent, white);
  }


  // Flat coordinates (in units) around a point of the skull given by azimuth and elevation.
  // Measured on screen and only squeezed sideways as the spot turns away, so features stay upright like ink on a sticker.
  bool decal(vec3 q, float az, float el, out vec2 e);
  bool spot(vec3 q, vec3 c, vec3 out3, out vec2 e) {
    mat3 toView = transpose(uHeadInv);
    vec3 n = toView * normalize(out3);
    vec2 d = (toView * (q - c)).xy;
    vec2 u = (toView * vec3(0., 1., 0.)).xy;
    u = length(u) > .05 ? normalize(u) : vec2(0., 1.);
    vec2 r = vec2(u.y, -u.x);
    float side = dot(n.xy, r);
    e = vec2(dot(d, r) / max(sqrt(1. - side * side), .16), dot(d, u));
    return n.z > .02 && dot(e, e) < 230.;
  }
  bool decal(vec3 q, float az, float el, out vec2 e) {
    vec3 c = vec3(sin(az) * cos(el), sin(el), cos(az) * cos(el));
    return spot(q, c * uSkull, c / uSkull, e);
  }
  // Where the mouth is: on the face, or below the tip of the snout.
  bool lips(vec3 q, out vec2 e) {
    if (uSnout.z < .5) return decal(q, uEye.y * .5, -.5, e);
    bool ok = spot(q, vec3(0., uSnout.x - uSnout.z * .27, uSnout.y + uSnout.z * .92), vec3(0., -.12, 1.), e);
    e.y += 1.2;
    return ok;
  }

  vec3 face(vec3 q, vec3 col) {
    vec2 e;
    if (uBlush.a > 0.) for (int s = -1; s <= 1; s += 2) if (decal(q, (uEyeAt.x + .29) * float(s) + uEye.y * .6, uEyeAt.y - .3, e)) col = mix(col, uBlush.rgb, uBlush.a * (1. - smoothstep(.45, 1., length(e / vec2(4.6, 2.9)))));
    if (skull(q) < 2.4 + max(0., uMelt.z - 10.) * .6 + uPuff.z * .4) for (int s = -1; s <= 1; s += 2) {
      if (!decal(q, uEyeAt.x * float(s) + uEye.y, uEyeAt.y + uEye.z, e)) continue;
      vec3 iris = s < 0 ? uIris2 : uIris;
      float open = uEye.x, a = 0.;
      if (uEye.w > 2.5) { // > <
        vec2 g = vec2(3.4 - e.x * float(s), abs(e.y)), k = vec2(.86, .51);
        a = line(length(g - k * clamp(dot(g, k), 0., 7.2)) - .95);
      } else if (uEye.w > 1.5) {
        float l = length(e), turnAt = atan(e.y, e.x) * float(s) / 6.28318;
        float d = abs(fract(l / 2.9 - turnAt + uFace.w) - .5) * 2.9;
        a = line(max(d - .62, l - 6.2));
      } else if (uEye.w > .5 || open < .2) {
        float up = uEye.w > .5 ? -1. : 1.;
        float y = up * e.y + 2.4 - e.x * e.x * .1;
        float across = abs(y) / sqrt(1. + .04 * e.x * e.x);
        a = line(length(vec2(max(abs(e.x) - 4., 0.), across)) - .8);
      } else {
        vec2 g = vec2(e.x, e.y / open);
        float l = max(length(g), 1e-3);
        float grad = max(length(vec2(g.x, g.y / open) / l), .2), R = 4.4 * uEyeKind.z * (1. + .24 * uMood.w);
        float lid = uMood.z > .02 ? (e.y - mix(6., .9, uMood.z) + e.x * float(s) * -.55 * uMood.z) * .87 : -9.; // slants down towards the nose
        if (uEyeKind.x > 3.5) { // with a drawn upper lid: 4 a dark eye in a ring of colour, 5 a white one with a large pupil
          float c = cos(uEyeForm.y * float(s)), k = sin(uEyeForm.y * float(s)); vec2 f = vec2(e.x * c + e.y * k, e.y * c - e.x * k), n = f / vec2(uEyeForm.x, open);
          float m = max(length(n), 1e-3), slope = max(length(vec2(n.x / uEyeForm.x, n.y / open) / m), .2), out2 = n.x * float(s) / R;
          float cut = f.y - R * mix(1.4 - uEyeForm.z * 1.6, 1.4, uMood.w), seen = lid > -8. ? line(lid) : 1., ball = max((m - R) / slope, cut), pen = uEyeKind.y * mix(.75, 1.7, smoothstep(-.3, .8, n.y / R));
          float edge = max((m - R) / slope - pen, cut - pen);
          if (uEyeForm.w > 0.) { vec2 w = f - vec2(float(s) * R * .82 * uEyeForm.x, R * .5); float a2 = clamp(w.x * float(s), 0., 2.6 * uEyeForm.w); edge = min(edge, length(w - vec2(a2 * float(s), a2 * .75)) - .75 + a2 * .16); }
          col = mix(col, iris, line(edge) * seen);
          if (uEyeKind.x > 4.5) {
            vec2 b = f - vec2(-float(s) * .14, .02) * R;
            col = mix(col, uWhite, line(ball) * seen); col = mix(col, iris, line(max(length(b / vec2(1., open)) - R * uPupil * (1. - .25 * uMood.w), cut)) * seen);
          } else { col = mix(col, uWhite, line(ball + .15) * seen); col = mix(col, iris, line(max((m - R * uPupil * (1. - .4 * uMood.w)) / slope, cut)) * seen); }
          if (open > .5) { float g2 = uEyeKind.x > 4.5 ? .24 : .27; col = mix(col, vec3(1.), min(line(max(length(e - vec2(-.24, .3 * open) * R) - g2 * R, cut)), seen)); col = mix(col, vec3(1.), line(length(e - vec2(.3, -.34 * open) * R) - .12 * R)); }
        } else if (uEyeKind.x > 2.5) { // 3: the black cat's eye on a coat of any colour, a thin ring on black of its own
          float seen = lid > -8. ? line(lid) : 1.;
          col = mix(col, vec3(.043, .04, .043), min(line((l - R) / grad - uEyeKind.y - .55), seen));
          col = mix(col, uWhite, min(line(abs(l - R) / grad - uEyeKind.y), seen));
          if (uMood.w > .3) col = mix(col, uWhite, line((l - 1.5) / grad));
        } else if (uEyeKind.x > 1.5) {
          a = line((l - R) / grad);
          if (lid > -8.) a = min(a, line(lid)); col = mix(col, iris, a); a = 0.;
          if (open > .5) { col = mix(col, uWhite, line(length(e - vec2(-1.2, 1.6 * open) * uEyeKind.z) - 1.25 * uEyeKind.z)); col = mix(col, uWhite, line(length(e - vec2(1.5, -1.5 * open) * uEyeKind.z) - .6 * uEyeKind.z)); }
        } else {
          float rr = R * mix(.5, 1.5, clamp(uPupil, 0., 1.)); // uPupil controls the hollow circle size
          if (uEyeKind.x > .5) { col = mix(col, uWhite, line((l - rr) / grad)); }
          a = line(max(abs(l - rr) / grad - uEyeKind.y, lid));
          if (uMood.z > .02) a = max(a, line(max(abs(lid) - uEyeKind.y, (l - rr) / grad - uEyeKind.y)));
          if (uMood.w > .3) a = max(a, line((l - 1.5) / grad)); // a small pupil: startled
        }
      }
      col = mix(col, iris, a);
    }
    if (uSnout.z > .5) { // a wet nose, and a mouth that always smiles a little
      if (spot(q, vec3(0., uSnout.x - uSnout.z * .27, uSnout.y + uSnout.z * .92), vec3(0., -.1, 1.), e) && uBead.y > .05 && uFace.x < .1 && uMood.y < .05) {
        // One continuous canine lip, rounded at both corners. Keep the tongue over it.
        float span = 4.8 * uBead.y;
        float x = min(abs(e.x), span);
        float smile = -.95 + (1.65 * uBead.y) * (x / span) * (x / span);
        float lip = length(vec2(abs(e.x) - x, e.y - smile)) - .56;
        col = mix(col, uNose, line(lip));
      }
      if (uTongue > .03 && lips(q, e)) { // panting
        float l = 5.4 * uTongue; vec2 t = vec2(e.x, e.y + 1. + clamp(-(e.y + 1.), 0., l - 2.3));
        col = mix(col, uNose, line(length(e * vec2(1., 1.5)) - 2.9)); col = mix(col, vec3(.95, .5, .52), line(length(t) - 2.4)); col = mix(col, vec3(.8, .34, .4), line(max(abs(e.x) - .34, max(e.y + .6, -e.y - l * .75))));
      }
      col = mix(col, uNose, line(nose(q) - .15));
    } else if ((uTabby & 32) > 0 && decal(q, uEye.y * .5, uBead.z, e)) { // nose and a short lip line
      vec2 t = vec2(abs(e.x), e.y) / uNoseSize; t.y += (uNoseSize.y - 1.) * .4;
      float tri2 = max(dot(t - vec2(2.5, 1.), normalize(vec2(1.6, -2.3))), t.y - 1.3) - .5;
      col = mix(col, uNose, line(tri2));
      t = vec2(abs(e.x), e.y);
      if (uFace.x < .1) col = mix(col, vec3(.3, .24, .23), line(min(max(abs(length(t - vec2(2., -2.8)) - 2.) - .38, e.y + 2.7), 9.)));
    }
    float hiss = uMood.y;
    if (hiss > .05 && lips(q, e)) { // wide open, with four teeth
      vec2 m = e + vec2(0., .6 + hiss), size = vec2(5.6, 5. * hiss + .4);
      float d = (length(m / size) - 1.) * min(size.x, size.y);
      col = mix(col, vec3(.55, .13, .19), line(d));
      col = mix(col, vec3(.90, .45, .50), line(max(d + .5, length((m + vec2(0., size.y * .72)) / vec2(3.6, 2.6)) * 2.6 - 2.6)));
      vec2 t = vec2(abs(m.x) - 2.9, m.y);
      float up = max(max(t.y - size.y * .84, -t.y + size.y * .84 - 3.4 * hiss), abs(t.x) - 1.15 * clamp((t.y - size.y * .84 + 3.4 * hiss) / 3.4, 0., 1.));
      float low = max(max(-t.y - size.y * .74, t.y + size.y * .74 - 2. * hiss), abs(t.x + .5) - .85 * clamp(1. - (t.y + size.y * .74) / 2., 0., 1.));
      col = mix(col, vec3(1., .99, .95), line(min(up, low)));
    }
    float mouth = hiss > .05 ? 0. : uFace.x;
    if (mouth > .05 && lips(q, e)) {
      float more = max(mouth - 1., 0.); // beyond 1 it is all mouth
      vec2 m = e + vec2(0., mouth - more * 1.9);
      vec2 size = vec2(1.6 + mouth + more * 1.9, 3.4 * mouth - more * 1.5);
      float d = (length(m / size) - 1.) * min(size.x, size.y);
      vec3 inside = vec3(.86, .36, .42);
      col = mix(col, mix(inside, vec3(.45, .1, .16), min(more * 2., 1.)), line(d));
      if (more > .05) col = mix(col, vec3(.93, .47, .52), line(max(d + .4, (length((m + vec2(0., size.y * .8)) / vec2(size.x * .8, size.y * .62)) - 1.) * 3.)));
    }
    if (uFace.y > .01 && decal(q, uEye.y * .5, .8, e)) {
      float a = atan(e.y, e.x), k = floor(a / .7854 + .5), b = k * .7854;
      vec2 t = vec2(cos(b), sin(b));
      float along = clamp(dot(e, t), 4.6, 7.2);
      float d = length(e - t * along) - 1.15;
      float glow = fract(k / 8. + uFace.z);
      col = mix(col, vec3(mix(.2, 1., glow * glow)), line(d) * uFace.y);
    }
    return col;
  }

  float shadow(vec2 v) {
    float s = uView.w, c = sqrt(1. - s * s);
    vec3 g = vec3(v, -v.y / s * c); // the point of the ground plane under this pixel
    if (abs(g.z) > 110.) return 0.;
    float res = 1., t = 1.5;
    for (int i = 0; i < 18; i++) {
      float d = map(g + uLight * t);
      res = min(res, .5 + d / (5. + t * .42));
      if (res <= 0. || t > 90.) break;
      t += clamp(d, 2.5, 14.);
    }
    res = clamp(res, 0., 1.);
    return 1. - res * res * (3. - 2. * res);
  }

  void main() {
    vec2 v = uView.xy + gl_FragCoord.xy * uView.z;
    if (any(lessThan(v, uBox.xy)) || any(greaterThan(v, uBox.zw))) { // nothing here but perhaps its shadow
      outColor = vec4(uFur, 0.);
      outGeo = vec4(0., 0., 1., v.y < 44. && v.y > -46. ? shadow(v) : 0.);
      return;
    }
    // Spikes are steeper than a distance may be, so the ray goes in smaller steps past them.
    float z = NEAR, best = 1e3, bestZ = 0., pace = uMood.x > .02 ? .5 : uFluff > .02 ? .72 : .82;
    bool hit = false;
    for (int i = 0; i < 96; i++) {
      float d = map(vec3(v, z));
      if (d < best) { best = d; bestZ = z; }
      if (d < .03) { hit = true; break; }
      z -= d * pace;
      if (z < FAR) break;
    }
    if (!hit && best < 9.) { // sharpen the closest approach
      float w = best * .6;
      for (int i = 0; i < 5; i++) {
        float a = map(vec3(v, bestZ + w)), b = map(vec3(v, bestZ - w));
        if (a < best) { best = a; bestZ += w; } else if (b < best) { best = b; bestZ -= w; }
        w *= .5;
      }
    }
    vec3 col = uFur;
    if (hit) {
      best = 0.;
      vec3 p = vec3(v, z);
      vec3 q = uHeadInv * (p - uHead);
      // A trace of light from above keeps the black from looking like a hole.
      vec2 h = vec2(.6, -.6);
      vec3 n = normalize(h.xyy * map(p + h.xyy) + h.yyx * map(p + h.yyx) + h.yxy * map(p + h.yxy) + h.xxx * map(p + h.xxx));
      col += uSheen * pow(clamp(dot(n, normalize(vec3(-.45, .8, .35))), 0., 1.), 2.2);
      float pid = part(p);
      if (uPlain > .5) col = uFur; else if (uCoat == 1) col = tabby(p, q, pid); else if (uCoat >= 20) col = catMarkings(p, q, pid); else if (uCoat > 1) col = markings(p, q, pid);
      if (uPaintCount > 0) col = paintOn(p, pid, col);
      if (uShade > 0.) col *= mix(1., .84 + .28 * clamp(dot(n, normalize(uLight)) * .5 + .5, 0., 1.), uShade);
      if (uInner.a > 0. && pid == 1.) col = mix(col, uInner.rgb, uInner.a * max(line(inner(q, uEarL)), line(inner(q, uEarR))));
      if (q.z > 0. && (skull(q) < 2.4 + max(0., uMelt.z - 10.) * .6 + uPuff.z * .7 || uSnout.z > .5 && snout(q) < 4.5 * uBead.x)) col = face(q, col);
    }
    float dep = clamp((z - FAR) / (NEAR - FAR), 0., 1.) * 255.;
    float sh = hit ? part(vec3(v, z)) / 255. : best > .5 ? shadow(v) : 1.; // the fourth channel holds the part inside the cat
    outColor = vec4(col, hit ? 1. : clamp(1. - best / uView.z, 0., 1.));
    outGeo = vec4(floor(dep) / 255., fract(dep), min(best / 12., 1.), sh);
  }`;

  // Picking pass: marches the very same ray with the same map(), part() and localOf() the drawing pass
  // uses, and writes the local coordinates of the hit in the frame of its part. One 4x1 RGBA8 target
  // carries x, y, z in pixels 0-2 as 16-bit fixed point (range -256..256, step ~0.008) and the part id
  // in pixel 3, so a single readPixels of 16 bytes fetches everything (one GPU sync, no float target).
  const PICK = GEO + `
  uniform vec2 uRay;
  out vec4 outData;
  vec2 bytesOf(float v) {
    float q = floor(clamp((v + 256.) / 512., 0., 1.) * 65535. + .5);
    float hi = floor(q / 256.);
    return vec2(hi, q - hi * 256.) / 255.;
  }
  void main() {
    int lane = int(gl_FragCoord.x);
    vec3 p; float gap;
    if (!march(uRay, p, gap)) { outData = vec4(0.); return; }
    float id = part(p);
    vec3 l = localOf(p, id);
    outData = vec4(lane == 0 ? bytesOf(l.x) : lane == 1 ? bytesOf(l.y) : lane == 2 ? bytesOf(l.z) : vec2(id / 255., 0.), 1., 1.);
  }`;

  // Pass 2: shadow, sticker border, fur, and thin lines where one body part overlaps another.
  const COMPOSE = `#version 300 es
  precision highp float;
  uniform sampler2D uColor, uGeo;
  uniform float uPx;       // units per pixel
  uniform vec3 uBorder, uRim;
  uniform float uBorderWidth, uShadow;
  uniform vec3 uMouth;     // where a dog's mouth is, in pixels, and how far around it no line may run across
  uniform vec4 uLine;      // a contour for light coats, which would drown in the white edge
  out vec4 frag;
  float depthOf(vec4 g) { return (g.r * 255. + g.g) / 255. * 192.; }
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy), top = textureSize(uGeo, 0) - 1;
    vec4 c = texelFetch(uColor, at, 0), g = texelFetch(uGeo, at, 0);
    float m = g.b * 12.;
    vec4 o = vec4(0., 0., 0., g.a * uShadow); // premultiplied from here on
    float border = clamp(.5 - (m - uBorderWidth) / uPx, 0., 1.);
    o = mix(o, vec4(uBorder, 1.), border);
    if (uLine.a > 0.) o = mix(o, vec4(uLine.rgb, 1.), clamp(.5 - (m - uLine.a) / uPx, 0., 1.));
    vec3 fur = c.rgb;
    if (c.a > .99) {
      // Where one part ends in front of another, draw a hairline that thins out as the two melt together.
      float here = depthOf(g), id = floor(g.a * 255. + .5), rim = 0., inside = 0.;
      for (int i = 0; i < 16; i++) {
        float a = float(i) * .3927;
        vec2 dir = vec2(cos(a), sin(a)) / uPx;
        inside += step(texelFetch(uGeo, clamp(at + ivec2(round(dir * 4.)), ivec2(0), top), 0).b, 0.);
        vec4 f = texelFetch(uGeo, clamp(at + ivec2(round(dir * 2.2)), ivec2(0), top), 0);
        if (f.b > 0.) continue;
        bool other = floor(f.a * 255. + .5) != id;
        float gap = here - depthOf(f);
        float w = 1.05 * (other ? smoothstep(2.2, 7., gap) : smoothstep(7., 13., gap));
        for (int j = 1; j <= 5; j++) {
          float d = float(j) * .22;
          if (d > w) break;
          vec4 n = texelFetch(uGeo, clamp(at + ivec2(round(dir * d)), ivec2(0), top), 0);
          if (n.b <= 0. && here - depthOf(n) > max(1.6, gap * .5)) { rim = 1.; break; }
        }
      }
      if (uMouth.z > 0.) rim *= smoothstep(.75, 1.1, length(gl_FragCoord.xy - uMouth.xy) / uMouth.z);
      fur = mix(fur, uRim, rim * smoothstep(.6, .85, inside / 16.));
    } else if (m < 3.) {
      // Pinholes between the legs would read as specks: fill them in.
      float around = 0.;
      for (int i = 0; i < 16; i++) {
        float a = float(i) * .3927;
        around += step(texelFetch(uGeo, clamp(at + ivec2(round(vec2(cos(a), sin(a)) * 3.4 / uPx)), ivec2(0), top), 0).b, 0.);
      }
      if (around > 13.5) c.a = 1.;
    }
    o = mix(o, vec4(fur, 1.), c.a);
    frag = o;
  }`;

  const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);

  const PAINT_MAX = Infinity, PARTS = 7, R_MIN = 1, R_MAX = 32, POS_MAX = 256, HEX6 = /^#[0-9a-f]{6}$/;
  const PAINT_CELL = 32, PAINT_GRID = 16;
  const PAINT_HEAD_W = 256, PAINT_HEAD_H = PARTS * PAINT_GRID * PAINT_GRID * PAINT_GRID / PAINT_HEAD_W;
  const PAINT_HEAD_TEXELS = PAINT_HEAD_W * PAINT_HEAD_H;
  const PAINT_MARK_W = 256, PAINT_MARKS_PER_ROW = 128, PAINT_LINK_W = 1024;

  // C.paint arrives as data and may be anything: turn it into a clean list of marks
  // [[part, x, y, z, radius, '#rrggbb' | 'erase'], ...] in exact order and the plain flag.
  // Bad marks are dropped one by one, numbers clamped to their range, 'erase' case-insensitive.
  function cleanPaint(paint) {
    const src = paint && typeof paint === 'object' ? paint : null;
    const plain = !!(src && src.plain === true);
    const list = src && Array.isArray(src.marks) ? src.marks : null;
    const marks = [];
    if (list) for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!Array.isArray(m) || m.length !== 6) continue;
      const [part, x, y, z, r] = m;
      if (![part, x, y, z, r].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
      const p = Math.round(part);
      if (p < 0 || p >= PARTS) continue;
      const c = typeof m[5] === 'string' ? m[5].trim().toLowerCase() : '';
      if (c !== 'erase' && !HEX6.test(c)) continue;
      const cl = (v) => Math.min(POS_MAX, Math.max(-POS_MAX, v));
      marks.push([p, cl(x), cl(y), cl(z), Math.min(R_MAX, Math.max(R_MIN, r)), c]);
    }
    return { plain, marks };
  }

  // Build the per-part 16^3 spatial index used by paintOn(). A mark is binned into every 32-unit
  // local-space cell its radius plus anti-alias margin can touch; each cell stores a newest-first
  // linked list, so the shader only visits marks that can actually affect its pixel.
  function buildPaintIndex(marks, margin = 8) {
    const heads = new Float32Array(PAINT_HEAD_TEXELS * 4);
    let links = new Float32Array(PAINT_LINK_W * 4);
    let linkCount = 0;
    const cellOf = (v) => Math.min(PAINT_GRID - 1, Math.max(0, Math.floor((v + POS_MAX) / PAINT_CELL)));
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i], reach = Math.abs(m[4]) + margin;
      const x0 = cellOf(m[1] - reach), x1 = cellOf(m[1] + reach);
      const y0 = cellOf(m[2] - reach), y1 = cellOf(m[2] + reach);
      const z0 = cellOf(m[3] - reach), z1 = cellOf(m[3] + reach);
      const partBase = m[0] * 4096;
      for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const cell = partBase + z * 256 + y * 16 + x;
        if (linkCount * 4 >= links.length) {
          const grown = new Float32Array(links.length * 2);
          grown.set(links);
          links = grown;
        }
        const o = linkCount * 4;
        links[o] = i;
        links[o + 1] = heads[cell * 4];
        heads[cell * 4] = linkCount + 1;
        linkCount++;
      }
    }
    return { heads, links, linkCount, margin };
  }

  const smoothJS = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  // JS mirror of earStrokeW/earStroke. Floppy ears read the live earL/R axis and write in the
  // neutral earHang frame about the same root; points outside the lobe keep head-local coords.
  function earStrokeJS(shape, q) {
    if (!shape || !shape.earFlat || !(shape.earFlat[0] > 0) || !shape.ear || !q) return q;
    const one = (tip, side) => {
      if (!tip) return [...q, 0];
      const R = [side * shape.ear[0], shape.ear[1], shape.ear[2]];
      const v = [tip[0] - R[0], tip[1] - R[1], tip[2] - R[2]], len = Math.hypot(...v);
      if (len < 1e-4) return [...q, 0];
      const e = v.map((n) => n / len), d = [q[0] - R[0], q[1] - R[1], q[2] - R[2]];
      const along = d[0] * e[0] + d[1] * e[1] + d[2] * e[2], u = along / len, s = Math.max(0, Math.min(1, u));
      const es = shape.earShape || [8, 2, 1, 1];
      const radius = es[0] + (es[1] - es[0]) * Math.pow(Math.max(s, 1e-4), Math.max(es[2], 0.01));
      const rd = Math.hypot(d[0] - e[0] * s * len, d[1] - e[1] * s * len, d[2] - e[2] * s * len);
      const w = (1 - smoothJS(1, 1.38, rd / Math.max(radius, 0.01))) * smoothJS(-0.18, 0.06, u) * (1 - smoothJS(1.04, 1.35, u));
      if (w <= 0) return [...q, 0];
      const ex = [1 - e[0] * e[0], -e[1] * e[0], -e[2] * e[0]], en = Math.hypot(...ex);
      if (en < 1e-4) return [...q, 0];
      ex[0] /= en; ex[1] /= en; ex[2] /= en;
      const ez = [e[1] * ex[2] - e[2] * ex[1], e[2] * ex[0] - e[0] * ex[2], e[0] * ex[1] - e[1] * ex[0]];
      const hang = shape.earHang || shape.earRest;
      const ref = hang && hang.length >= 3 ? [side * hang[0], hang[1], hang[2]] : null;
      let lr = ref ? Math.hypot(...ref) : 0, r;
      if (lr > 1e-4) r = ref.map((n) => n / lr);
      else { r = e; lr = len; }
      let rx = [1 - r[0] * r[0], -r[1] * r[0], -r[2] * r[0]], rn = Math.hypot(...rx);
      if (rn < 1e-4) { rx = [-r[2] * r[0], -r[2] * r[1], 1 - r[2] * r[2]]; rn = Math.hypot(...rx); }
      rx[0] /= rn; rx[1] /= rn; rx[2] /= rn;
      const rz = [r[1] * rx[2] - r[2] * rx[1], r[2] * rx[0] - r[0] * rx[2], r[0] * rx[1] - r[1] * rx[0]];
      const a = d[0] * ex[0] + d[1] * ex[1] + d[2] * ex[2];
      const b = d[0] * ez[0] + d[1] * ez[1] + d[2] * ez[2];
      const mapped = [0, 1, 2].map((i) => a * rx[i] + b * rz[i] + u * lr * r[i]);
      return [R[0] + mapped[0], R[1] + mapped[1], R[2] + mapped[2], w];
    };
    const outL = one(shape.earL, 1), outR = one(shape.earR, -1), wL = outL[3], wR = outR[3];
    return q.map((v, i) => { const a = v + (outL[i] - v) * wL; return a + (outR[i] - a) * wR; });
  }

  // The JS mirror of GLSL frameOf/localOf, used by tests to check pick()'s local coordinates
  // against the pose on the CPU. p: a point in view space; shape: from CatPose.solve.
  // Part 0 (torso) is skin coordinates on the reference cylinder; other parts are rigid frames.
  // Part 1 uses canonical floppy-ear coordinates when the shape opts into flat ears.
  function localOfJS(shape, p, part) {
    const a = shape.a, b = shape.b;
    if (part === 0) {
      const ox = b[0], oy = b[1], oz = b[2], bx = a[0] - ox, by = a[1] - oy, bz = a[2] - oz;
      const dx = p[0] - ox, dy = p[1] - oy, dz = p[2] - oz;
      const h = (dx * bx + dy * by + dz * bz) / Math.max(bx * bx + by * by + bz * bz, 1);
      const rx = dx - bx * h, ry = dy - by * h, rz = dz - bz * h;
      const bl = Math.sqrt(bx * bx + by * by + bz * bz) || 1, axX = bx / bl, axY = by / bl, axZ = bz / bl;
      const s = shape.side, sd = s[0] * axX + s[1] * axY + s[2] * axZ;
      let lx = [s[0] - axX * sd, s[1] - axY * sd, s[2] - axZ * sd];
      const ln = Math.hypot(...lx); lx = lx.map((v) => v / ln);
      const ly = [lx[1] * axZ - lx[2] * axY, lx[2] * axX - lx[0] * axZ, lx[0] * axY - lx[1] * axX];
      const lat = Math.atan2(rx * lx[0] + ry * lx[1] + rz * lx[2], rx * ly[0] + ry * ly[1] + rz * ly[2]);
      const r = (v) => Math.round(v * 1e4) / 1e4;
      return [r(15 * Math.sin(lat)), r((h - 0.5) * 26), r(15 * Math.cos(lat))];
    }
    let o, X, Y, Z;
    if (part === 1) {
      const m = shape.headInv;
      o = shape.head; X = [m[0], m[3], m[6]]; Y = [m[1], m[4], m[7]]; Z = [m[2], m[5], m[8]];
    } else {
      const i = part > 5 ? 14 : 2 + (part - 2) * 3;
      o = [a[i * 4], a[i * 4 + 1], a[i * 4 + 2]];
      const d = [b[i * 4] - o[0], b[i * 4 + 1] - o[1], b[i * 4 + 2] - o[2]], len = Math.hypot(...d);
      Y = len > 1e-3 ? d.map((v) => v / len) : [0, -1, 0];
      const side = shape.side, r = [Y[1] * side[2] - Y[2] * side[1], Y[2] * side[0] - Y[0] * side[2], Y[0] * side[1] - Y[1] * side[0]], rl = Math.hypot(...r);
      Z = rl > 1e-3 ? r.map((v) => v / rl) : shape.fwd;
      X = [Z[1] * Y[2] - Z[2] * Y[1], Z[2] * Y[0] - Z[0] * Y[2], Z[0] * Y[1] - Z[1] * Y[0]];
    }
    const dv = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    const q = [X, Y, Z].map((ax) => dv[0] * ax[0] + dv[1] * ax[1] + dv[2] * ax[2]);
    const out = part === 1 ? earStrokeJS(shape, q) : q;
    return out.map((v) => Math.round(v * 1e4) / 1e4);
  }

  // ---- shared studio ------------------------------------------------------
  // Every renderer draws into one hidden WebGL2 canvas ("the studio"); the visible canvas handed to
  // create() stays a plain 2D canvas and only receives the finished picture through drawImage. No
  // visible canvas is ever bound to WebGL, so a missing WebGL2 or a lost context can fall back to
  // the independent 2D cat below on the next frame and recover to WebGL afterwards.
  const GL_OPTS = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' };
  const LOSS_WINDOW = 10 * 60 * 1000, MAX_FALLS = 3, DEFAULT_QUIET = 20000, COST_SS_LIMIT = 14, COST_MIN_MPX = 0.5;
  const MAX_DRAW_ERRORS = 3; // consecutive throwing frames before WebGL is given up for good
  const quietDefault = () => {
    const cfg = typeof window !== 'undefined' ? window.CatRenderConfig : null;
    return cfg && Number.isFinite(cfg.quietMs) && cfg.quietMs >= 0 ? cfg.quietMs : DEFAULT_QUIET;
  };
  const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const safeHex = (v, fb) => (typeof v === 'string' && HEX6.test(v) ? hex(v) : hex(fb));
  const clamp01 = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5);

  const studio = {
    canvas: null, gl: null, up: false, off: false, lost: false, unavailable: false,
    soft: false, chip: '', cost: 0, falls: [], lastError: '',
    quiet: quietDefault(), ssCap: 2, recovering: false, drawErrors: 0,
  };
  const sState = {
    vert: null, vao: null, programs: new Map(), targets: new Map(), pickFbo: null, pickTex: null,
    parallel: null, timer: null, queries: [], slow: 0, timerSeq: 0,
    timerId: null, retryCount: 0, listeners: new Set(), lastAnnounced: '',
    detach: null, settleTimer: null,
  };
  const livePaintStates = new Set();

  function drawReady() {
    if (!studio.up || studio.off || !studio.gl || studio.gl.isContextLost()) return false;
    const m = sState.programs.get('march'), c = sState.programs.get('compose');
    return !!(m && m.ready && c && c.ready);
  }
  function settledNow() {
    if (studio.off || studio.unavailable) return true;
    if (!studio.up || studio.lost) return false;
    for (const q of sState.programs.values()) if (!q.ready && !q.bad) return false;
    return true;
  }
  function plainNow() { return studio.off || !studio.up || !drawReady(); }
  function stateNow() {
    if (studio.off) return studio.unavailable ? 'unavailable' : 'disabled';
    if (studio.unavailable) return 'unavailable';
    if (studio.lost || (!studio.up && studio.gl)) return 'lost';
    if (!studio.up || !drawReady()) return studio.recovering ? 'recovering' : 'compiling';
    return 'webgl';
  }
  function snapshot() {
    return {
      state: stateNow(), plain: plainNow(), settled: settledNow(), up: studio.up, off: studio.off,
      lost: studio.lost, unavailable: studio.unavailable, soft: studio.soft, cost: studio.cost,
      timed: !!sState.timer, chip: studio.chip, falls: studio.falls.length, lastError: studio.lastError,
      recovering: studio.recovering, quietMs: studio.quiet, ssCap: studio.ssCap,
    };
  }
  function emit(force) {
    const snap = snapshot();
    if (!force && snap.state === sState.lastAnnounced) return;
    sState.lastAnnounced = snap.state;
    for (const fn of Array.from(sState.listeners)) {
      try { fn(snap); } catch (e) { /* a listener must never break drawing */ }
    }
  }

  // Per-renderer paint textures live in the shared context and are rebuilt after a context restore.
  function ensurePaintTextures(ps) {
    const gl = studio.gl;
    if (!gl) return;
    if (ps.marksTex && !ps.texDirty) return;
    livePaintStates.add(ps);
    ps.marksTex = gl.createTexture(); ps.headsTex = gl.createTexture(); ps.linksTex = gl.createTexture();
    const initFloatTex = (t, w, h, data) => {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    };
    gl.activeTexture(gl.TEXTURE2); initFloatTex(ps.marksTex, PAINT_MARK_W, 1, ps.marksData);
    gl.activeTexture(gl.TEXTURE3); initFloatTex(ps.headsTex, PAINT_HEAD_W, PAINT_HEAD_H, new Float32Array(PAINT_HEAD_TEXELS * 4));
    gl.activeTexture(gl.TEXTURE4); initFloatTex(ps.linksTex, PAINT_LINK_W, 1, new Float32Array(PAINT_LINK_W * 4));
    gl.activeTexture(gl.TEXTURE0);
    ps.marksRows = 1; ps.linksRows = 1; ps.paintSource = undefined; ps.texDirty = false; ps.cleanMarks = [];
  }

  // Paint storage is dynamic RGBA32F: marks (two texels each), per-cell heads and linked-list links.
  // Rebuilt/re-uploaded only when the paint object, its marks array, plain, or the anti-alias margin
  // changes; steady frames only read the textures.
  function syncPaintFor(ps, paint, aa) {
    const gl = studio.gl;
    if (!gl) return;
    const maxTex = ps.maxTex || (ps.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE));
    ensurePaintTextures(ps);
    const src = paint && typeof paint === 'object' ? paint : null;
    const plain = !!(src && src.plain === true);
    const list = src && Array.isArray(src.marks) ? src.marks : null;
    const len = list ? list.length : 0;
    const margin = Math.max(8, Math.ceil(Math.max(0, Number.isFinite(aa) ? aa : 0) / 8) * 8);
    if (src === ps.paintSource && list === ps.paintList && len === ps.paintLen && plain === ps.paintPlain && ps.paintIndex && ps.paintIndex.margin >= margin) return;
    const sameList = src === ps.paintSource && list === ps.paintList && len === ps.paintLen && ps.paintIndex;
    ps.paintSource = src; ps.paintList = list; ps.paintLen = len; ps.paintPlain = plain; ps.plainOn = plain;
    if (sameList && ps.paintIndex.margin >= margin) return; // only plain changed
    if (sameList) {
      ps.paintIndex = buildPaintIndex(ps.cleanMarks, margin);
    } else {
      const clean = cleanPaint(paint);
      ps.cleanMarks = clean.marks;
      ps.marksCount = ps.cleanMarks.length;
      const n = ps.marksCount;
      const rows = Math.max(1, Math.ceil(n / PAINT_MARKS_PER_ROW));
      if (rows > maxTex) throw new Error('Paint has too many marks for this WebGL texture limit');
      const need = rows * PAINT_MARK_W * 4;
      if (ps.marksData.length < need) ps.marksData = new Float32Array(need);
      for (let i = 0; i < n; i++) {
        const m = ps.cleanMarks[i], o = i * 8, erase = m[5] === 'erase', rgb = erase ? [0, 0, 0] : hex(m[5]);
        ps.marksData[o] = m[0]; ps.marksData[o + 1] = m[1]; ps.marksData[o + 2] = m[2]; ps.marksData[o + 3] = m[3];
        ps.marksData[o + 4] = rgb[0]; ps.marksData[o + 5] = rgb[1]; ps.marksData[o + 6] = rgb[2];
        ps.marksData[o + 7] = erase ? -m[4] : m[4];
      }
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, ps.marksTex);
      const data = ps.marksData.subarray(0, rows * PAINT_MARK_W * 4);
      if (rows > ps.marksRows) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, PAINT_MARK_W, rows, 0, gl.RGBA, gl.FLOAT, data);
        ps.marksRows = rows;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PAINT_MARK_W, rows, gl.RGBA, gl.FLOAT, data);
      }
      ps.paintIndex = buildPaintIndex(ps.cleanMarks, margin);
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, ps.headsTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PAINT_HEAD_W, PAINT_HEAD_H, gl.RGBA, gl.FLOAT, ps.paintIndex.heads);
    const rows = Math.max(1, Math.ceil(ps.paintIndex.linkCount / PAINT_LINK_W));
    if (rows > maxTex) throw new Error('Paint spatial index is too large for this WebGL texture limit');
    const links = ps.paintIndex.links.length >= rows * PAINT_LINK_W * 4 ? ps.paintIndex.links.subarray(0, rows * PAINT_LINK_W * 4) : new Float32Array(rows * PAINT_LINK_W * 4);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, ps.linksTex);
    if (rows > ps.linksRows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, PAINT_LINK_W, rows, 0, gl.RGBA, gl.FLOAT, links);
      ps.linksRows = rows;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PAINT_LINK_W, rows, gl.RGBA, gl.FLOAT, links);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  // Render targets are cached per size and super-sampling factor, so a steady frame reuses its FBOs.
  function makeTarget(w, h, k) {
    const gl = studio.gl, pw = w * k, ph = h * k;
    const mkTex = (slot, fbo) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + slot, gl.TEXTURE_2D, t, 0);
      return t;
    };
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const tex = [mkTex(0, fbo), mkTex(1, fbo)];
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    const flatFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, flatFbo);
    const flat = mkTex(0, flatFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const flatComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete || !flatComplete) throw new Error('Incomplete WebGL framebuffer');
    return { w, h, k, fbo, tex, flat, flatFbo, lastUsed: nowMs() };
  }

  function targetFor(w, h, k) {
    const key = w + 'x' + h + '@' + k;
    let t = sState.targets.get(key);
    if (t) { t.lastUsed = nowMs(); return t; }
    if (sState.targets.size >= 8) {
      let oldestKey = null, oldest = Infinity;
      for (const [kk, vv] of sState.targets) if (vv.lastUsed < oldest) { oldest = vv.lastUsed; oldestKey = kk; }
      const old = sState.targets.get(oldestKey);
      if (old) { deleteTarget(old); sState.targets.delete(oldestKey); }
    }
    t = makeTarget(w, h, k);
    sState.targets.set(key, t);
    return t;
  }

  function deleteTarget(t) {
    const gl = studio.gl;
    if (!gl || gl.isContextLost()) return;
    for (const tx of t.tex) gl.deleteTexture(tx);
    gl.deleteTexture(t.flat);
    gl.deleteFramebuffer(t.fbo); gl.deleteFramebuffer(t.flatFbo);
  }

  function releaseGpuResources() {
    const gl = studio.gl;
    if (gl && !gl.isContextLost()) {
      for (const q of sState.programs.values()) {
        if (q.p) gl.deleteProgram(q.p);
        if (q.f) gl.deleteShader(q.f);
      }
      if (sState.vert) gl.deleteShader(sState.vert);
      if (sState.vao) gl.deleteVertexArray(sState.vao);
      for (const t of sState.targets.values()) deleteTarget(t);
      if (sState.pickFbo) gl.deleteFramebuffer(sState.pickFbo);
      if (sState.pickTex) gl.deleteTexture(sState.pickTex);
      for (const qq of sState.queries) gl.deleteQuery(qq.q);
    }
    sState.programs = new Map(); sState.targets = new Map(); sState.queries = [];
    sState.vert = null; sState.vao = null; sState.pickFbo = null; sState.pickTex = null;
    for (const ps of livePaintStates) { ps.texDirty = true; ps.maxTex = 0; }
  }

  function earHangOf(shape) {
    const h = shape.earHang || shape.earRest;
    if (h && h.length >= 3) return h;
    return shape.earL ? [shape.earL[0] - shape.ear[0], shape.earL[1] - shape.ear[1], shape.earL[2] - shape.ear[2]] : [0, -1, 0];
  }

  // Geometry uniforms shared by drawing and picking, so both run map() on the same pose.
  function geomUniforms(P, shape, coat) {
    const gl = studio.gl;
    gl.uniform4fv(P.u('uA'), shape.a);
    gl.uniform4fv(P.u('uB'), shape.b);
    gl.uniform3fv(P.u('uHead'), shape.head);
    gl.uniform3fv(P.u('uSkull'), shape.skull);
    gl.uniformMatrix3fv(P.u('uHeadInv'), false, shape.headInv);
    gl.uniform3fv(P.u('uEarL'), shape.earL);
    gl.uniform3fv(P.u('uEarR'), shape.earR);
    gl.uniform3fv(P.u('uEarHang'), earHangOf(shape));
    gl.uniform4fv(P.u('uSnout'), shape.snout);
    gl.uniform4fv(P.u('uMood'), shape.mood);
    gl.uniform3fv(P.u('uMelt'), shape.melt);
    gl.uniform1f(P.u('uFluff'), coat.fluff || 0);
    gl.uniform3fv(P.u('uEarFlat'), shape.earFlat);
    gl.uniform1f(P.u('uRump'), shape.rump);
    gl.uniform4fv(P.u('uPuff'), shape.puff);
    gl.uniform3fv(P.u('uBead'), [coat.bead || 1, coat.smile === undefined ? 1 : coat.smile, coat.noseAt || -0.3]);
    for (const [n, v] of [['uFwd', shape.fwd], ['uSide', shape.side], ['uUp', shape.up]]) gl.uniform3fv(P.u(n), v);
    gl.uniform4fv(P.u('uEarShape'), shape.earShape);
    gl.uniform4fv(P.u('uCheek'), shape.cheek);
    gl.uniform3fv(P.u('uEarRoot'), shape.ear);
  }

  function beginProgram(key, frag) {
    const gl = studio.gl;
    const q = { key, p: gl.createProgram(), f: gl.createShader(gl.FRAGMENT_SHADER), ready: false, bad: false, at: {} };
    gl.shaderSource(q.f, frag); gl.compileShader(q.f);
    gl.attachShader(q.p, sState.vert); gl.attachShader(q.p, q.f);
    gl.linkProgram(q.p);
    q.u = (n) => (n in q.at ? q.at[n] : (q.at[n] = gl.getUniformLocation(q.p, n)));
    sState.programs.set(key, q);
    return q;
  }

  // Compile and link are polled instead of blocked on, so a slow driver never stalls a frame.
  function program(key, frag, critical = true) {
    if (!studio.up || studio.off || !studio.gl) return null;
    let q = sState.programs.get(key);
    if (!q) q = beginProgram(key, frag);
    const gl = studio.gl;
    if (!q.ready && !q.bad && !gl.isContextLost()) {
      if (sState.parallel && !gl.getProgramParameter(q.p, sState.parallel.COMPLETION_STATUS_KHR)) return q;
      if (gl.getProgramParameter(q.p, gl.LINK_STATUS)) q.ready = true;
      else {
        q.bad = true;
        const log = (gl.getShaderInfoLog(q.f) || '') + ' ' + (gl.getProgramInfoLog(q.p) || '');
        studio.lastError = key + ' program: ' + log.trim();
        try { console.error('CatRender shader failed:', studio.lastError); } catch (e) { /* ignore */ }
        if (critical) failStudio('shader: ' + studio.lastError);
      }
    }
    return q;
  }

  // beginContext() only starts the warm-up compile; with KHR_parallel_shader_compile the link is still
  // in flight there, so the frame path polls it and flips ready. Without this a driver that never
  // finishes inside the create() call would stay on the 2D fallback forever.
  function pollPrograms() {
    const gl = studio.gl;
    if (!gl || !studio.up || studio.off || gl.isContextLost()) return;
    const m = sState.programs.get('march'), c = sState.programs.get('compose'), k = sState.programs.get('pick');
    if (m && m.ready && c && c.ready && k && (k.ready || k.bad)) return;
    program('march', MARCH, true);
    program('compose', COMPOSE, true);
    // pick() used to compile this lazily on the first click, so that click ran before the link
    // finished and returned null. Warm it with the others; a bad pick shader must not fail the studio.
    program('pick', PICK, false);
  }

  // Measures the draw pass with EXT_disjoint_timer_query_webgl2 where it exists and, when the GPU is
  // too slow per megapixel, drops super-sampling for good (ssCap) instead of guessing from the chip.
  function clocked(points, draw) {
    const gl = studio.gl, ext = sState.timer;
    if (ext) {
      while (sState.queries.length) {
        const first = sState.queries[0];
        if (!gl.getQueryParameter(first.q, gl.QUERY_RESULT_AVAILABLE)) break;
        sState.queries.shift();
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
        const ns = gl.getQueryParameter(first.q, gl.QUERY_RESULT);
        gl.deleteQuery(first.q);
        // A small canvas (~100x100, 0.04 Mpx) spends most of its pass on fixed per-call overhead, so
        // normalising to ms/Mpx reports hundreds of ms/Mpx on a fast GPU and would disable
        // super-sampling for good. Only judge cost where the per-pixel term dominates; tiny targets
        // keep ssCap and fall back to the software-renderer check instead.
        if (!disjoint && ns > 0 && first.points > 0 && !gl.isContextLost() && first.points / 1e6 >= COST_MIN_MPX) {
          const sample = (ns / 1e6) / (first.points / 1e6); // milliseconds per megapixel
          studio.cost = studio.cost > 0 ? studio.cost * 0.75 + sample * 0.25 : sample;
          sState.slow = studio.cost > COST_SS_LIMIT ? sState.slow + 1 : Math.max(0, sState.slow - 1);
          if (sState.slow >= 4 && studio.ssCap > 1) { studio.ssCap = 1; emit(true); }
        }
      }
    }
    const canQuery = !!ext && sState.queries.length < 4 && (sState.timerSeq++ % 4 === 0);
    const q = canQuery ? gl.createQuery() : null;
    if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    draw();
    if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); sState.queries.push({ q, points }); }
  }

  function beginContext() {
    const gl = studio.gl;
    if (!gl || gl.isContextLost()) return false;
    const about = gl.getExtension('WEBGL_debug_renderer_info');
    studio.chip = about ? String(gl.getParameter(about.UNMASKED_RENDERER_WEBGL)) : '';
    studio.soft = /swiftshader|llvmpipe|basic render|software/i.test(studio.chip);
    studio.off = false; studio.unavailable = false; studio.lost = false; studio.up = true;
    sState.parallel = gl.getExtension('KHR_parallel_shader_compile');
    sState.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    sState.slow = 0; studio.cost = 0; studio.drawErrors = 0;
    sState.vao = gl.createVertexArray();
    sState.vert = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(sState.vert, VERT); gl.compileShader(sState.vert);
    // One-ray picking target: a 4x1 RGBA8 attachment read back with readPixels.
    sState.pickFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sState.pickFbo);
    sState.pickTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, sState.pickTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sState.pickTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    program('march', MARCH, true); // warm the shared compile once per context
    program('compose', COMPOSE, true);
    program('pick', PICK, false); // same warm-up for the picking program, so the first click hits
    studio.recovering = true;
    for (const ps of livePaintStates) { ps.texDirty = true; ps.maxTex = 0; }
    emit(true);
    return !studio.off;
  }

  function detachOldCanvas() {
    if (sState.timerId) { clearTimeout(sState.timerId); sState.timerId = null; }
    if (sState.detach) { try { sState.detach(); } catch (e) { /* ignore */ } sState.detach = null; }
    if (sState.settleTimer) { clearTimeout(sState.settleTimer); sState.settleTimer = null; }
  }

  function openStudio() {
    if (typeof document === 'undefined') return false;
    if (studio.gl || studio.off) return studio.up;
    detachOldCanvas();
    releaseGpuResources();
    const cv = document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    let gl = null;
    try { gl = cv.getContext('webgl2', GL_OPTS); } catch (e) { gl = null; }
    if (!gl) {
      studio.gl = null; studio.canvas = null; studio.up = false; studio.lost = false; studio.unavailable = true;
      studio.recovering = false; studio.lastError = 'WebGL2 is not available';
      emit(true);
      return false;
    }
    const onLost = (e) => {
      if (e && e.preventDefault) e.preventDefault(); // keep the context restorable
      if (studio.canvas !== cv || studio.lost || studio.off) return;
      studio.up = false; studio.lost = true; studio.recovering = true; studio.unavailable = false;
      const now = nowMs();
      studio.falls = studio.falls.filter((t) => now - t < LOSS_WINDOW).concat(now);
      releaseGpuResources();
      for (const ps of livePaintStates) { ps.texDirty = true; ps.maxTex = 0; }
      if (studio.falls.length >= MAX_FALLS) {
        studio.off = true; studio.lost = false; studio.recovering = false;
        studio.lastError = 'WebGL2 context lost ' + MAX_FALLS + ' times; staying on the 2D fallback';
        emit(true);
        return;
      }
      // Wait before touching the context again: restoring inside the lost handler is unreliable.
      sState.timerId = setTimeout(() => {
        sState.timerId = null;
        if (studio.off || !studio.lost) return;
        const old = studio.gl;
        if (old && !old.isContextLost()) { releaseGpuResources(); if (beginContext()) return; }
        studio.canvas = null; studio.gl = null; studio.lost = false;
        detachOldCanvas();
        if (openStudio()) return;
        scheduleUnavailableRetry();
      }, studio.quiet);
      emit(true);
    };
    const onRestored = () => {
      if (studio.canvas !== cv || studio.off) return;
      if (sState.timerId) { clearTimeout(sState.timerId); sState.timerId = null; }
      releaseGpuResources();
      beginContext();
      emit(true);
    };
    cv.addEventListener('webglcontextlost', onLost, false);
    cv.addEventListener('webglcontextrestored', onRestored, false);
    sState.detach = () => { cv.removeEventListener('webglcontextlost', onLost); cv.removeEventListener('webglcontextrestored', onRestored); };
    studio.canvas = cv; studio.gl = gl;
    beginContext();
    return true;
  }

  function scheduleUnavailableRetry() {
    if (sState.timerId || studio.off) return;
    if (sState.retryCount >= 3) return;
    const delays = [1500, 5000, 15000];
    const d = delays[sState.retryCount++];
    studio.recovering = true;
    emit(true);
    sState.timerId = setTimeout(() => {
      sState.timerId = null;
      if (studio.off) return;
      studio.unavailable = false;
      if (openStudio()) { studio.recovering = true; emit(true); return; }
      scheduleUnavailableRetry();
    }, d);
  }

  function ensureStudio() {
    if (studio.off || studio.up || studio.lost) return;
    if (studio.gl) return;
    const ok = openStudio();
    if (!ok && !sState.timerId) scheduleUnavailableRetry();
  }

  function failStudio(reason) {
    studio.lastError = String(reason || 'WebGL2 error');
    try { console.error('CatRender stopped using WebGL:', studio.lastError); } catch (e) { /* ignore */ }
    studio.off = true; studio.up = false; studio.lost = false; studio.recovering = false;
    if (sState.timerId) { clearTimeout(sState.timerId); sState.timerId = null; }
    emit(true);
  }

  // ---- independent 2D cat --------------------------------------------------
  // Fallback and recovery frames only. Built from the pose capsules and the coat's own colours, so it
  // needs no WebGL at all and reads nothing from the shaders above.
  function drawSimple(canvas, g, C, shape, ppu, fx, fy, ground) {
    if (!g) return;
    const TAU = Math.PI * 2, ox = VIEW.left * ppu + (fx || 0), oy = VIEW.up * ppu + (fy || 0);
    const X = (x) => x * ppu + ox, Y = (y) => -y * ppu + oy;
    const col = (v, fb) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fb);
    const fur = col(C.fur, '#8f8b86'), edge = col(C.edge, '#fbfaf6'), rim = col(C.rim, fur);
    const pale = col(C.pale, fur), accent = col(C.accent, fur), third = col(C.third, fur);
    const stripe = col(C.stripe, accent), noseCol = col(C.nose, '#2a2022');
    const innerCol = col(C.inner, accent), blush = col(C.blush, fur);
    const iris1 = col(C.eye, '#e5b341'), iris2 = col(C.eye2, iris1);
    const lwEdge = 2 * (2.8 + (C.line ? C.seam || 1.05 : 0)) + 1.2;
    const kind = Number.isFinite(C.kind) ? Math.round(C.kind) : 0;
    const dogCoat = kind === 30 || kind === 31 || kind === 32;
    const floppy = !!(shape.earFlat && shape.earFlat[0] > 0);
    const muzzleCol = dogCoat && kind !== 30 ? fur : pale;
    const bellyCol = dogCoat && kind !== 30 ? fur : pale;
    const earCol = kind === 31 ? third : dogCoat ? accent : fur;
    const sn = shape.snout || [0, 0, 0, 1];
    const a = shape.a, b = shape.b;

    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (ground > 0) {
      g.fillStyle = 'rgba(38,30,24,' + (0.13 * Math.min(1, ground)).toFixed(3) + ')';
      g.beginPath(); g.ellipse(X(2), Y(1.5), 42 * ppu, 6.5 * ppu, 0, 0, TAU); g.fill();
    }
    // Work in view units (y up); the negative y scale puts it on the 2D canvas.
    g.setTransform(ppu, 0, 0, -ppu, ox, oy);
    g.lineJoin = 'round'; g.lineCap = 'round';

    const capsulePath = (x0, y0, r0, x1, y1, r1) => {
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
      if (len < 1e-4) { g.beginPath(); g.arc(x0, y0, Math.max(0.05, r0, r1), 0, TAU); return; }
      const ang = Math.atan2(dy, dx), beta = Math.acos(Math.max(-1, Math.min(1, (r0 - r1) / len)));
      g.beginPath();
      g.arc(x1, y1, Math.max(0.05, r1), ang - beta, ang + beta, false);
      g.arc(x0, y0, Math.max(0.05, r0), ang + beta, ang - beta + TAU, false);
      g.closePath();
    };
    const paintCapsule = (p0, p1, fill, edgeWidth) => {
      capsulePath(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      g.fillStyle = fill; g.fill();
      if (edgeWidth !== 0) { g.strokeStyle = edge; g.lineWidth = edgeWidth || lwEdge; g.stroke(); }
    };
    const at = (arr, i) => [arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3]];

    // Coarse groups drawn back to front by view depth (the camera sits at +z).
    const groups = [];
    const tail = [];
    for (let i = 14; i < 22; i++) {
      const p = at(a, i), q = at(b, i);
      tail.push({ z: (p[2] + q[2]) * 0.5, p, q, tip: i === 21 });
    }
    tail.sort((u, v) => u.z - v.z);
    groups.push({
      z: tail.reduce((s, t) => s + t.z, 0) / Math.max(1, tail.length),
      draw() {
        for (const t of tail) {
          const tc = kind === 32 ? (t.tip ? fur : third)
            : t.tip && (C.kind === 1 || kind === 30) ? (C.kind === 1 ? stripe : pale) : fur;
          paintCapsule(t.p, t.q, tc);
        }
      },
    });
    for (const idx of [[2, 3, 4], [5, 6, 7], [8, 9, 10], [11, 12, 13]]) {
      const bones = idx.map((i) => [at(a, i), at(b, i)]);
      const zz = bones.reduce((s, bb) => s + bb[0][2] + bb[1][2], 0) / 6;
      const legBase = dogCoat ? fur : (idx[0] === 8 || idx[0] === 11 ? third : fur);
      groups.push({
        z: zz,
        draw() {
          for (let bi = 0; bi < bones.length; bi++) {
            const [p, q] = bones[bi];
            const fill = bi === 2 && kind === 30 ? pale : bi === 2 && kind === 31 ? accent : legBase;
            paintCapsule(p, q, fill);
          }
        },
      });
    }

    // Head: onHead(e_i) - head are the head's local axes in view space; project the skull ellipsoid.
    const hp = shape.onHead([0, 0, 0]);
    const eX = shape.onHead([1, 0, 0]), eY = shape.onHead([0, 1, 0]), eZ = shape.onHead([0, 0, 1]);
    const ux = [eX[0] - hp[0], eX[1] - hp[1], eX[2] - hp[2]];
    const uy = [eY[0] - hp[0], eY[1] - hp[1], eY[2] - hp[2]];
    const uz = [eZ[0] - hp[0], eZ[1] - hp[1], eZ[2] - hp[2]];
    const localToView = (v) => [
      ux[0] * v[0] + uy[0] * v[1] + uz[0] * v[2],
      ux[1] * v[0] + uy[1] * v[1] + uz[1] * v[2],
      ux[2] * v[0] + uy[2] * v[1] + uz[2] * v[2],
    ];
    const skull = shape.skull;
    const cX = [ux[0] * skull[0], ux[1] * skull[0]], cY = [uy[0] * skull[1], uy[1] * skull[1]], cZ = [uz[0] * skull[2], uz[1] * skull[2]];
    const sxx = cX[0] * cX[0] + cY[0] * cY[0] + cZ[0] * cZ[0];
    const syy = cX[1] * cX[1] + cY[1] * cY[1] + cZ[1] * cZ[1];
    const sxy = cX[0] * cX[1] + cY[0] * cY[1] + cZ[0] * cZ[1];
    const mid = (sxx + syy) * 0.5, det = Math.hypot((sxx - syy) * 0.5, sxy);
    const erx = Math.sqrt(Math.max(1, mid + det)), ery = Math.sqrt(Math.max(1, mid - det));
    const erot = -Math.atan2(2 * sxy, sxx - syy) * 0.5; // y is flipped on the canvas

    groups.push({
      z: (a[0] + b[0] + a[1] + b[1]) * 0.25,
      draw() {
        paintCapsule(at(a, 0), at(b, 0), fur);
        paintCapsule(at(a, 1), at(b, 1), fur);
        if (kind === 32) { // black saddle across the back, safely inside the white torso edge
          const c0 = at(a, 0), c1 = at(b, 0), rr = Math.max(1, Math.min(c0[3], c1[3]));
          const up = shape.up || [0, 1, 0], ul = Math.hypot(up[0], up[1]) || 1;
          const mx = (c0[0] + c1[0]) * 0.5 + up[0] / ul * rr * 0.36;
          const my = (c0[1] + c1[1]) * 0.5 + up[1] / ul * rr * 0.36;
          const along = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);
          g.save(); g.fillStyle = third; g.beginPath();
          g.ellipse(mx, my, Math.max(0.2, Math.min(along * 0.45, rr * 0.82)), rr * 0.42,
            Math.atan2(c1[1] - c0[1], c1[0] - c0[0]), 0, Math.PI * 2);
          g.fill(); g.restore();
        }
        if (C.belly !== false && a[88] !== undefined) paintCapsule(at(a, 22), at(b, 22), bellyCol, 0);
        if (C.kind === 1 && C.accent) { // one soft saddle so a tabby still reads as one
          const c0 = at(a, 0);
          g.save(); g.globalAlpha = 0.35; g.fillStyle = accent;
          g.beginPath(); g.ellipse((c0[0] + at(b, 0)[0]) / 2, (c0[1] + at(b, 0)[1]) / 2 + 3, c0[3] * 0.9, c0[3] * 0.55, 0, 0, TAU); g.fill(); g.restore();
        }
      },
    });

    groups.push({
      z: hp[2],
      draw() {
        const root = shape.ear || [0, 0, 0];
        const ears = [shape.earL, shape.earR].filter(Boolean)
          .map((t) => ({ root: shape.onHead([Math.sign(t[0] || 1) * root[0], root[1], root[2]]), tip: shape.onHead(t) }))
          .sort((u, v) => u.root[2] - v.root[2]);
        const er = shape.earShape ? shape.earShape[0] : 8, et = shape.earShape ? shape.earShape[1] : 1.8;
        const nearEar = e => floppy && (e.root[2] + e.tip[2]) * .5 > hp[2];
        const drawEar = e => {
          paintCapsule([e.root[0], e.root[1], Math.max(2.4, er * 0.9)], [e.tip[0], e.tip[1], Math.max(0.9, et * 1.15)], earCol);
        };
        for (const e of ears) if (!nearEar(e)) drawEar(e);
        if (!floppy && shape.fwd[2] > -0.1 && innerCol) {
          g.save(); g.globalAlpha = 0.75;
          for (const e of ears) {
            const i0 = [e.root[0] + (e.tip[0] - e.root[0]) * 0.22, e.root[1] + (e.tip[1] - e.root[1]) * 0.22];
            const i1 = [e.root[0] + (e.tip[0] - e.root[0]) * 0.74, e.root[1] + (e.tip[1] - e.root[1]) * 0.74];
            paintCapsule([i0[0], i0[1], Math.max(1.1, er * 0.46)], [i1[0], i1[1], Math.max(0.5, et * 0.7)], innerCol, 0);
          }
          g.restore();
        }
        g.beginPath(); g.ellipse(hp[0], hp[1], erx, ery, erot, 0, TAU);
        g.fillStyle = fur; g.fill();
        if (dogCoat) {
          const viewFront = localToView([0, 0, 1])[2], frontSign = viewFront >= 0 ? 1 : -1;
          const patch = (cx, cy, rx, ry, fill) => {
            g.save(); g.beginPath(); g.ellipse(hp[0], hp[1], erx, ery, erot, 0, TAU); g.clip();
            g.beginPath();
            for (let i = 0; i <= 28; i++) {
              const t = i / 28 * Math.PI * 2, nx = cx + rx * Math.cos(t), ny = cy + ry * Math.sin(t);
              const nz = frontSign * Math.sqrt(Math.max(0.015, 1 - nx * nx - ny * ny));
              const v = shape.onHead([nx * skull[0], ny * skull[1], nz * skull[2]]);
              if (i === 0) g.moveTo(v[0], v[1]); else g.lineTo(v[0], v[1]);
            }
            g.closePath(); g.fillStyle = fill; g.fill(); g.restore();
          };
          if (kind === 32 && Math.abs(viewFront) > 0.06) {
            patch(0.37, 0.18, 0.28, 0.36, accent); patch(-0.37, 0.18, 0.28, 0.36, accent);
          } else if (kind === 31 && viewFront > 0.05) {
            patch(0.36, 0.29, 0.17, 0.085, accent); patch(-0.36, 0.29, 0.17, 0.085, accent);
          }
        }
        g.strokeStyle = edge; g.lineWidth = lwEdge; g.stroke();
        for (const e of ears) if (nearEar(e)) drawEar(e);
        if (sn[2] > 0.5) { // muzzle, in head-local space but not turned with the head
          const mc = shape.onHead([0, sn[0], sn[1] * 0.62]);
          g.beginPath(); g.ellipse(mc[0], mc[1], sn[2] * 1.1, sn[2] * 0.95, 0, 0, TAU);
          g.fillStyle = muzzleCol; g.fill(); g.strokeStyle = edge; g.lineWidth = lwEdge * 0.8; g.stroke();
        }

        // Features are inked in device pixels, anchored at projected skull points.
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        const frontOf = (localP, localN) => {
          const nd = localToView(localN), nl = Math.hypot(nd[0], nd[1], nd[2]) || 1;
          const p = shape.onHead(localP);
          return { x: X(p[0]), y: Y(p[1]), nx: nd[0] / nl, ny: nd[1] / nl, nz: nd[2] / nl };
        };
        const eyeAt = shape.eyeAt || [0.4, -0.1], look = C.look || [0, 0.74, 1];
        const open = shape.eye[0], mode = shape.eye[3] || 0, blink = Math.max(0.2, open);
        const mood = shape.mood ? shape.mood[3] || 0 : 0;
        const R = 4.4 * (look[2] || 1) * (1 + 0.24 * mood) * ppu;
        if (C.blush) {
          g.save(); g.globalAlpha = C.blushed || 0.3; g.fillStyle = blush;
          for (const s of [-1, 1]) {
            const az = (eyeAt[0] + 0.29) * s + shape.eye[1] * 0.6, el = eyeAt[1] - 0.3;
            const nx = Math.sin(az) * Math.cos(el), ny = Math.sin(el), nz = Math.cos(az) * Math.cos(el);
            const f = frontOf([nx * skull[0], ny * skull[1], nz * skull[2]], [nx, ny, nz]);
            if (f.nz <= 0.05) continue;
            g.beginPath(); g.ellipse(f.x, f.y, 5.8 * ppu, 3.6 * ppu, 0, 0, TAU); g.fill();
          }
          g.restore();
        }
        for (const s of [-1, 1]) {
          const az = eyeAt[0] * s + shape.eye[1], el = eyeAt[1] + shape.eye[2];
          const nx = Math.sin(az) * Math.cos(el), ny = Math.sin(el), nz = Math.cos(az) * Math.cos(el);
          const f = frontOf([nx * skull[0], ny * skull[1], nz * skull[2]], [nx, ny, nz]);
          if (f.nz <= 0.04) continue;
          const iris = s < 0 ? iris2 : iris1;
          const rx = R * Math.max(0.24, Math.min(1, f.nz * 1.25)), ry = R;
          if (mode > 2.5) { // a happy X
            g.strokeStyle = iris; g.lineWidth = Math.max(1.5, 1.6 * ppu);
            const d = R * 0.72;
            g.beginPath(); g.moveTo(f.x - d, f.y - d); g.lineTo(f.x + d, f.y + d); g.moveTo(f.x + d, f.y - d); g.lineTo(f.x - d, f.y + d); g.stroke();
          } else if (mode > 1.5) { // dizzy spiral
            g.strokeStyle = iris; g.lineWidth = Math.max(1.2, 1.3 * ppu);
            g.beginPath();
            for (let t = 0; t <= Math.PI * 4.5; t += 0.3) {
              const rr = R * 1.2 * (t / (Math.PI * 4.5));
              const px = f.x + Math.cos(t) * rr, py = f.y + Math.sin(t) * rr * (rx / R);
              if (t === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
            g.stroke();
          } else if (mode > 0.5 || open < 0.2) { // a closed lid
            const up = mode > 0.5 ? -1 : 1;
            g.strokeStyle = iris; g.lineWidth = Math.max(1.5, 1.7 * ppu);
            g.beginPath(); g.moveTo(f.x - rx * 0.95, f.y + up * ry * 0.2);
            g.quadraticCurveTo(f.x, f.y + up * ry * 1.15, f.x + rx * 0.95, f.y + up * ry * 0.2); g.stroke();
          } else { // the ring eye: a hollow circle whose hole follows uPupil
            const ringR = Math.max(R * 0.42, R * (0.5 + clamp01(C.pupil === undefined ? 0.5 : C.pupil)));
            g.strokeStyle = iris; g.lineWidth = Math.max(1.4, (look[1] || 0.85) * 2 * ppu);
            g.beginPath(); g.ellipse(f.x, f.y, ringR * (rx / R), ringR * blink * (ry / R), 0, 0, TAU); g.stroke();
            if (open > 0.5) {
              g.fillStyle = C.white || '#ffffff';
              g.beginPath(); g.arc(f.x - ringR * 0.32, f.y - ringR * blink * 0.34, Math.max(0.7, ringR * 0.2), 0, TAU); g.fill();
            }
          }
        }
        let nx0 = 0, ny0 = 0, noseOk = false;
        if (sn[2] > 0.5) {
          const p = shape.onHead([0, sn[0] - sn[2] * 0.27, sn[1] + sn[2] * 0.9]);
          nx0 = X(p[0]); ny0 = Y(p[1]); noseOk = localToView([0, -0.1, 1])[2] > -1;
          if (noseOk) {
            const bead = C.bead || 1;
            g.fillStyle = noseCol;
            g.beginPath(); g.ellipse(nx0, ny0, 3.6 * bead * ppu, 2.6 * bead * ppu, 0, 0, TAU); g.fill();
          }
        } else {
          const az = shape.eye[1] * 0.5, el = C.noseAt === undefined ? -0.3 : C.noseAt;
          const nx = Math.sin(az) * Math.cos(el), ny = Math.sin(el), nz = Math.cos(az) * Math.cos(el);
          const f = frontOf([nx * skull[0], ny * skull[1], nz * skull[2]], [nx, ny, nz]);
          noseOk = f.nz > 0.06; nx0 = f.x; ny0 = f.y;
          if (noseOk) {
            const ns = C.noseSize || [1, 1];
            g.fillStyle = noseCol;
            g.beginPath(); g.moveTo(nx0, ny0 + 1.5 * ns[1] * ppu);
            g.lineTo(nx0 - 2.7 * ns[0] * ppu, ny0 - 1.5 * ns[1] * ppu);
            g.lineTo(nx0 + 2.7 * ns[0] * ppu, ny0 - 1.5 * ns[1] * ppu);
            g.closePath(); g.fill();
          }
        }
        if (noseOk) {
          g.strokeStyle = rim; g.globalAlpha = 0.6; g.lineWidth = Math.max(0.8, 0.8 * ppu);
          g.beginPath(); g.moveTo(nx0 - 3.2 * ppu, ny0 + 3.2 * ppu);
          g.quadraticCurveTo(nx0 - 1.5 * ppu, ny0 + 5 * ppu, nx0, ny0 + 3.6 * ppu);
          g.quadraticCurveTo(nx0 + 1.5 * ppu, ny0 + 5 * ppu, nx0 + 3.2 * ppu, ny0 + 3.2 * ppu); g.stroke();
          g.globalAlpha = 1;
          if (shape.tongue > 0.05 || shape.face[0] > 0.2) {
            g.fillStyle = '#f07c86';
            g.beginPath(); g.ellipse(nx0, ny0 + 5.6 * ppu, 2.4 * ppu, (3 + 3 * shape.tongue) * ppu, 0, 0, TAU); g.fill();
          }
        }
        g.restore();
      },
    });

    groups.sort((u, v) => u.z - v.z);
    for (const gr of groups) gr.draw();
    g.restore();
  }

  // One draw pass into a cached target, then blitted into the bottom-left of the studio canvas.
  function shoot(ps, C, shape, ppu, fx, fy, samples, ground, width, height) {
    if (!drawReady()) return false;
    const gl = studio.gl;
    let ss = Math.max(1, Math.min(2, samples | 0 || 1));
    if (studio.soft || studio.ssCap < 2) ss = 1;
    const march = sState.programs.get('march'), compose = sState.programs.get('compose');
    if (!march || !compose || !march.ready || !compose.ready) return false;
    const t = targetFor(width, height, ss);
    if (studio.canvas.width < width || studio.canvas.height < height) {
      studio.canvas.width = Math.max(studio.canvas.width, width);
      studio.canvas.height = Math.max(studio.canvas.height, height);
    }
    clocked(width * height * ss * ss, () => {
      gl.bindVertexArray(sState.vao);
      gl.viewport(0, 0, width * ss, height * ss);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);

      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.useProgram(march.p);
      const box = [1e3, 1e3, -1e3, -1e3], grow = (x, y, r) => { box[0] = Math.min(box[0], x - r); box[1] = Math.min(box[1], y - r); box[2] = Math.max(box[2], x + r); box[3] = Math.max(box[3], y + r); };
      for (const q of [shape.a, shape.b]) for (let i = 0; i < q.length; i += 4) grow(q[i], q[i + 1], q[i + 3] + 10);
      grow(shape.head[0], shape.head[1], 40);
      for (const e of [shape.earL, shape.earR]) { const p = shape.onHead(e); grow(p[0], p[1], 14); }
      gl.uniform4fv(march.u('uBox'), box);
      gl.uniform4fv(march.u('uA'), shape.a);
      gl.uniform4fv(march.u('uB'), shape.b);
      gl.uniform3fv(march.u('uHead'), shape.head);
      gl.uniform3fv(march.u('uSkull'), shape.skull);
      gl.uniformMatrix3fv(march.u('uHeadInv'), false, shape.headInv);
      gl.uniform3fv(march.u('uEarRoot'), shape.ear);
      gl.uniform3fv(march.u('uEarL'), shape.earL);
      gl.uniform3fv(march.u('uEarR'), shape.earR);
      gl.uniform3fv(march.u('uEarHang'), earHangOf(shape));
      gl.uniform4fv(march.u('uEye'), shape.eye);
      gl.uniform4fv(march.u('uFace'), shape.face);
      gl.uniform4fv(march.u('uMood'), shape.mood);
      gl.uniform3fv(march.u('uMelt'), shape.melt);
      gl.uniform3fv(march.u('uLight'), shape.light);
      // The canvas is anchored at its top, so measure the bottom edge from there.
      const ux = -VIEW.left - (fx || 0) / ppu, uy = VIEW.up - height / ppu + (fy || 0) / ppu;
      gl.uniform4f(march.u('uView'), ux, uy, 1 / ppu / ss, shape.sinE);
      syncPaintFor(ps, C.paint, 1.5 / ppu / ss);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, ps.marksTex);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, ps.headsTex);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, ps.linksTex);
      gl.uniform1i(march.u('uMarks'), 2);
      gl.uniform1i(march.u('uPaintHeads'), 3);
      gl.uniform1i(march.u('uPaintLinks'), 4);
      gl.uniform1i(march.u('uPaintCount'), ps.marksCount);
      gl.uniform1f(march.u('uPlain'), ps.plainOn ? 1 : 0);
      gl.uniform1f(march.u('uStandard'), C.standard === true ? 1 : 0);
      gl.uniform3fv(march.u('uFur'), safeHex(C.fur, '#888888'));
      gl.uniform1i(march.u('uCoat'), Number.isFinite(C.kind) ? C.kind : 0);
      gl.uniform1i(march.u('uTabby'), C.tabby !== undefined ? C.tabby : C.kind === 1 ? 7 : C.nose ? 32 : 0);
      gl.uniform3fv(march.u('uAccent'), safeHex(C.accent, C.fur || '#888888'));
      gl.uniform1f(march.u('uShade'), C.shade === undefined ? 0 : C.shade);
      gl.uniform1f(march.u('uStripes'), C.stripes === undefined ? 1 : C.stripes);
      gl.uniform3fv(march.u('uThird'), safeHex(C.third, C.fur || '#888888'));
      gl.uniform3fv(march.u('uNose'), safeHex(C.nose, '#1f1613'));
      gl.uniform3fv(march.u('uIris2'), safeHex(C.eye2, C.eye || '#ffffff'));
      gl.uniform4fv(march.u('uSnout'), shape.snout);
      gl.uniform2fv(march.u('uEyeAt'), shape.eyeAt);
      gl.uniform1f(march.u('uTongue'), Math.max(shape.tongue, shape.eye[0] > 0.3 && shape.face[0] < 0.05 && shape.mood[1] < 0.05 && shape.mood[2] < 0.1 ? C.tongue || 0 : 0));
      gl.uniform1f(march.u('uPupil'), C.pupil === undefined ? 1.75 : C.pupil);
      gl.uniform1f(march.u('uFluff'), C.fluff || 0);
      gl.uniform1f(march.u('uSeed'), C.seed || 0);
      gl.uniform3fv(march.u('uEarFlat'), shape.earFlat); gl.uniform1f(march.u('uRump'), shape.rump); gl.uniform4fv(march.u('uPuff'), shape.puff); gl.uniform4fv(march.u('uEyeForm'), C.eyes || [1, 0, 0, 0]); gl.uniform2fv(march.u('uNoseSize'), C.noseSize || [1, 1]);
      const floppyEar = shape.earFlat && shape.earFlat[0] > 0;
      gl.uniform4fv(march.u('uInner'), [...safeHex(C.inner, C.fur || '#888888'), C.inner && !floppyEar ? 1 : 0]);
      gl.uniform4fv(march.u('uBlush'), [...safeHex(C.blush, C.fur || '#888888'), C.blush ? C.blushed || 0.5 : 0]);
      gl.uniform3fv(march.u('uBead'), [C.bead || 1, C.smile === undefined ? 1 : C.smile, C.noseAt || -0.3]);
      gl.uniform3fv(march.u('uEyeKind'), C.look || [0, 0.74, 1]);
      gl.uniform3fv(march.u('uWhite'), safeHex(C.white, '#ffffff'));
      gl.uniform3fv(march.u('uStripe'), safeHex(C.stripe, C.fur || '#888888'));
      gl.uniform3fv(march.u('uPale'), safeHex(C.pale, C.fur || '#888888'));
      for (const [n, v] of [['uFwd', shape.fwd], ['uSide', shape.side], ['uUp', shape.up]]) gl.uniform3fv(march.u(n), v);
      gl.uniform4fv(march.u('uEarShape'), shape.earShape);
      gl.uniform4fv(march.u('uCheek'), shape.cheek);
      gl.uniform3f(march.u('uSheen'), 0, 0, 0);
      gl.uniform3fv(march.u('uIris'), safeHex(C.eye, '#ffffff'));
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, t.flatFbo);
      gl.useProgram(compose.p);
      t.tex.forEach((tx, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, tx);
      });
      gl.uniform1i(compose.u('uColor'), 0);
      gl.uniform1i(compose.u('uGeo'), 1);
      gl.uniform1f(compose.u('uPx'), 1 / ppu / ss);
      gl.uniform3f(compose.u('uMouth'), ((VIEW.left + shape.mouthAt[0]) * ppu + (fx || 0)) * ss, (height - (VIEW.up - shape.mouthAt[1]) * ppu - (fy || 0)) * ss, shape.snout[2] > 0.5 ? 8.5 * ppu * ss : 0);
      gl.uniform3fv(compose.u('uBorder'), safeHex(C.edge, '#fbfaf6'));
      gl.uniform3fv(compose.u('uRim'), safeHex(C.rim, C.fur || '#888888'));
      const seam = C.line ? C.seam || 1.05 : 0;
      gl.uniform4fv(compose.u('uLine'), [...safeHex(C.line, '#000000'), seam]);
      gl.uniform1f(compose.u('uBorderWidth'), 2.8 + seam);
      gl.uniform1f(compose.u('uShadow'), 0.17 * ground);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.flatFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, width * ss, height * ss, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    });
    if (!studio.gl || studio.gl.isContextLost()) return false;
    if (studio.recovering) { studio.recovering = false; emit(true); }
    return true;
  }

  // Shared proxy for renderer.gl: forwards to whichever studio context is live, and keeps returning the
  // renderer's own canvas. WEBGL_lose_context is neutralised here, because one renderer closing (the
  // paint editor) must never take the shared context down; real faults come through _debug below.
  const safeLoseExt = { loseContext() {}, restoreContext() {} };
  function makeGlFacade(getVisibleCanvas) {
    const target = typeof WebGL2RenderingContext !== 'undefined' ? Object.create(WebGL2RenderingContext.prototype) : {};
    return new Proxy(target, {
      get(_, prop) {
        if (prop === 'canvas') return getVisibleCanvas();
        if (prop === 'isContextLost') return () => !studio.gl || studio.lost || studio.gl.isContextLost();
        const gl = studio.gl;
        if (!gl) {
          if (prop === 'getExtension') return () => null;
          if (prop === 'getParameter') return () => null;
          return undefined;
        }
        if (prop === 'getExtension') {
          return (name) => (name === 'WEBGL_lose_context' ? safeLoseExt : gl.getExtension(name));
        }
        const v = gl[prop];
        return typeof v === 'function' ? v.bind(gl) : v;
      },
      set(_, prop, value) {
        if (prop === 'canvas') return false;
        const gl = studio.gl;
        if (gl) { gl[prop] = value; return true; }
        return true;
      },
      has(_, prop) { return prop in target || (studio.gl ? prop in studio.gl : false); },
    });
  }

  function createRenderer(canvas, who) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('CatRender.create needs a canvas');
    const g2d = canvas.getContext('2d');
    const coatOf = (q) => (typeof q === 'string' ? window.CatLooks.coat(q) : q); // see looks.js
    let coatRef = who;
    let C = coatOf(who);
    const facade = makeGlFacade(() => canvas);
    const ps = {
      marksTex: null, headsTex: null, linksTex: null, texDirty: true, maxTex: 0,
      marksRows: 1, linksRows: 1, paintSource: undefined, paintList: null, paintLen: 0, paintPlain: false,
      paintIndex: null, cleanMarks: [], marksCount: 0, plainOn: false, marksData: new Float32Array(PAINT_MARK_W * 4),
    };
    livePaintStates.add(ps);
    ensureStudio();

    let width = Math.ceil((VIEW.left + VIEW.right) * 1), height = Math.ceil((VIEW.up + VIEW.down) * 1);
    const pickBuf = new Uint8Array(16);
    // Each view picks against its own visible pose, even when another view drew more recently.
    let lastDraw = null;

    // x, y in the renderer canvas's own pixels, origin top-left. Returns null off the cat or whenever
    // WebGL is not the thing drawing, else { part, x, y, z } in that part's local units (-256..256).
    function pick(x, y) {
      const last = lastDraw;
      if (!last || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      const px = Math.round(x), py = Math.round(y), { h, ppu, ux, uy } = last;
      if (px < 0 || py < 0 || px >= width || py >= h) return null;
      if (!studio.up || studio.off || studio.lost || !studio.gl || studio.gl.isContextLost()) return null;
      try {
        const pickProg = program('pick', PICK, false);
        if (!pickProg || !pickProg.ready || pickProg.bad) return null;
        const gl = studio.gl;
        // The same view point the drawn pixel covered: uView.x + fragX * uView.z, written without ss.
        const rx = ux + (px + .5) / ppu, ry = uy + (h - py - .5) / ppu;
        gl.bindVertexArray(sState.vao);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, sState.pickFbo);
        gl.viewport(0, 0, 4, 1);
        gl.useProgram(pickProg.p);
        geomUniforms(pickProg, last.shape, last.coat);
        gl.uniform2f(pickProg.u('uRay'), rx, ry);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, 4, 1, gl.RGBA, gl.UNSIGNED_BYTE, pickBuf);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const b = pickBuf;
        if (b[3] !== 255) return null;
        const dec = (hi, lo) => (hi * 256 + lo) / 65535 * 512 - 256;
        const r2 = (v) => Math.round(v * 100) / 100;
        return { part: b[12], x: r2(dec(b[0], b[1])), y: r2(dec(b[4], b[5])), z: r2(dec(b[8], b[9])) };
      } catch (e) {
        studio.lastError = String((e && e.message) || e);
        emit(true);
        return null;
      }
    }

    // shape: result of CatPose.solve. ppu: device pixels per unit. fx, fy: sub-pixel shift.
    // samples: 2 draws at double size and averages, 1 is for slow graphics chips.
    // Returns true when WebGL drew it, false when the 2D fallback did; never throws for a GL fault.
    let lastSamples = 1;
    function render(shape, ppu, fx = 0, fy = 0, samples = 2, ground = 1) {
      C = coatOf(coatRef);
      const w = Math.ceil((VIEW.left + VIEW.right) * ppu), h = Math.ceil((VIEW.up + VIEW.down) * ppu);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      width = w; height = h;
      if (!studio.off && !studio.up && !studio.lost) ensureStudio();
      pollPrograms();
      let usedGl = false;
      if (drawReady()) {
        try {
          lastSamples = studio.soft || studio.ssCap < 2 ? 1 : Math.max(1, Math.min(2, samples | 0 || 1));
          usedGl = shoot(ps, C, shape, ppu, fx || 0, fy || 0, samples, ground, w, h);
        } catch (e) {
          if (studio.gl && studio.gl.isContextLost()) {
            // The canvas's own webglcontextlost handler takes over from here.
            studio.up = false; studio.lost = true; releaseGpuResources();
          } else {
            // One throwing frame only drops to the 2D cat for that frame; WebGL is given up only when
            // the same fault keeps repeating, so a single bad shape or transient GL error recovers.
            studio.drawErrors += 1;
            if (studio.drawErrors >= MAX_DRAW_ERRORS) failStudio((e && e.message) || e);
            else { studio.lastError = String((e && e.message) || e); emit(true); }
          }
          usedGl = false;
        }
      }
      if (usedGl) {
        studio.drawErrors = 0; // a clean frame clears the streak, so only a repeating fault disables WebGL
        g2d.save();
        g2d.setTransform(1, 0, 0, 1, 0, 0);
        g2d.globalCompositeOperation = 'copy';
        g2d.drawImage(studio.canvas, 0, studio.canvas.height - h, w, h, 0, 0, w, h);
        g2d.restore();
        lastDraw = { shape, coat: C, ppu, h, ux: -VIEW.left - (fx || 0) / ppu, uy: VIEW.up - h / ppu + (fy || 0) / ppu };
      } else {
        lastDraw = null;
        drawSimple(canvas, g2d, C, shape, ppu, fx || 0, fy || 0, ground);
      }
      emit(false);
      return usedGl;
    }

    function dispose() {
      lastDraw = null;
      livePaintStates.delete(ps);
      const gl = studio.gl;
      if (gl && !gl.isContextLost()) for (const t of [ps.marksTex, ps.headsTex, ps.linksTex]) if (t) gl.deleteTexture(t);
      ps.marksTex = ps.headsTex = ps.linksTex = null;
      ps.texDirty = true;
    }

    return {
      canvas,
      get gl() { return studio.gl ? facade : null; },
      get soft() { return !studio.up ? true : studio.soft; },
      get lastSamples() { return lastSamples; },
      get plain() { return plainNow(); },
      get settled() { return settledNow(); },
      get state() { return stateNow(); },
      render,
      pick,
      dispose,
      coat(q) { coatRef = q; C = coatOf(q); },
    };
  }

  // Start over from a clean slate: drop the shared context and try WebGL2 again.
  function retry() {
    if (sState.timerId) { clearTimeout(sState.timerId); sState.timerId = null; }
    releaseGpuResources();
    detachOldCanvas();
    // failStudio() only flips flags, so the old context is still alive here and openStudio() would
    // reuse it and keep reporting the dead state. Release it explicitly and start a fresh one.
    const old = studio.gl;
    if (old && !old.isContextLost()) {
      const ext = old.getExtension('WEBGL_lose_context');
      if (ext) { try { ext.loseContext(); } catch (e) { /* ignore */ } }
    }
    studio.gl = null; studio.canvas = null;
    studio.off = false; studio.unavailable = false; studio.lost = false; studio.up = false;
    studio.falls = []; sState.retryCount = 0; studio.recovering = false; sState.slow = 0; studio.ssCap = 2;
    studio.drawErrors = 0;
    if (openStudio()) return true;
    scheduleUnavailableRetry();
    return false;
  }

  const debugApi = {
    get state() { return stateNow(); },
    snapshot,
    onChange(fn) {
      if (typeof fn !== 'function') return () => {};
      sState.listeners.add(fn);
      return () => sState.listeners.delete(fn);
    },
    // Fault injection: only the shared studio can be lost, so tests never rely on a renderer's canvas.
    loseContext() {
      ensureStudio();
      const gl = studio.gl;
      const ext = gl && gl.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      ext.loseContext();
      return true;
    },
    restoreContext() {
      const gl = studio.gl;
      const ext = gl && gl.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      ext.restoreContext();
      return true;
    },
    setQuiet(ms) { if (Number.isFinite(ms) && ms >= 0) studio.quiet = ms; },
    retry,
  };

  // Long whiskers, on the canvas above the animal: g in units, y down, the origin under the body; ppu: pixels to a unit.
  function whiskers(g, shape, coat, ppu = 2) {
    if (!coat.whiskers) return;
    const [w, h, d] = shape.skull, at = (v) => { const p = shape.onHead(v); return [p[0], -p[1], p[2]]; }, mid = shape.head[2];
    g.save(); g.lineCap = 'round';
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
      const a = at([s * w * (0.32 + (i % 2) * 0.05), -h * (0.42 + i * 0.05), d * 0.98]), b = at([s * w * (0.98 - i * 0.05), -h * (0.36 + i * 0.17), d * 0.8]), c = at([s * w * (1.4 - i * 0.13), -h * (0.78 + i * 0.3), d * 0.5]);
      if (a[2] < mid + 5) continue; // on the side that looks away
      if (ppu < 1.1 && i % 2) continue;
      for (const [wide, col] of ppu < 1.1 ? [[0.95 / ppu, coat.whiskers[0]]] : [[Math.max(0.95, 1.7 / ppu), coat.whiskers[1]], [Math.max(0.5, 0.9 / ppu), coat.whiskers[0]]]) { g.strokeStyle = col; g.lineWidth = wide; g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(b[0], b[1], c[0], c[1]); g.stroke(); }
    }
    g.restore();
  }

  window.CatRender = { create: createRenderer, VIEW, CAPSULES, whiskers, retry, _debug: debugApi, _core: { cleanPaint, buildPaintIndex, localOfJS, earStrokeJS, drawSimple, PAINT_MAX } };
})();
