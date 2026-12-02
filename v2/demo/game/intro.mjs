const WIDTH = 1280;
const HEIGHT = 720;

function polygon(ctx, color, points) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#171611';
  ctx.lineWidth = 3;
  ctx.stroke();
}

function rect(ctx, color, x, y, width, height) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, height);
}

function sky(ctx, top, bottom, horizon) {
  const gradient = ctx.createLinearGradient(0, 0, 0, horizon);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  rect(ctx, gradient, 0, 0, WIDTH, HEIGHT);
}

function haze(ctx, x, y, radius, color) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(1, 'transparent');
  rect(ctx, light, x - radius, y - radius, radius * 2, radius * 2);
}

function hospital(ctx) {
  sky(ctx, '#135962', '#111c21', 560);
  polygon(ctx, '#30403a', [[0, 0], [609, 259], [609, 387], [0, 696]]);
  polygon(ctx, '#46534a', [[1280, 0], [682, 258], [682, 384], [1280, 628]]);
  polygon(ctx, '#242c27', [[0, 0], [1280, 0], [682, 258], [609, 259]]);
  polygon(ctx, '#474b3f', [[0, 696], [609, 387], [682, 384], [1280, 628], [1280, 720], [0, 720]]);
  rect(ctx, '#151e18', 611, 266, 70, 125);
  rect(ctx, '#2b3c30', 620, 276, 48, 113);
  rect(ctx, '#819482', 655, 284, 5, 65);
  polygon(ctx, '#181f1a', [[97, 90], [284, 171], [284, 522], [97, 617]]);
  polygon(ctx, '#212e28', [[277, 170], [303, 168], [302, 526], [277, 539]]);
  polygon(ctx, '#26352d', [[1020, 113], [1213, 29], [1213, 601], [1020, 524]]);
  polygon(ctx, '#65786a', [[1043, 159], [1117, 130], [1117, 286], [1043, 282]]);
  polygon(ctx, '#576458', [[1280, 413], [687, 345], [687, 350], [1280, 440]]);
  polygon(ctx, '#16241d', [[0, 472], [606, 350], [606, 357], [0, 501]]);

  for (const [y, span, brightness] of [[108, 254, '#becab0'], [190, 130, '#829080'], [232, 65, '#596c58']]) {
    haze(ctx, 646, y, span * .9, 'rgba(177,196,160,.12)');
    polygon(ctx, brightness, [[646 - span, y], [646 + span, y], [646 + span * .87, y + 9], [646 - span * .87, y + 9]]);
  }
  haze(ctx, 648, 340, 140, 'rgba(156,174,124,.28)');
  polygon(ctx, '#161b17', [[844, 509], [1130, 530], [1183, 591], [872, 567]]);
  polygon(ctx, '#647066', [[851, 489], [1127, 506], [1169, 542], [874, 530]]);
  rect(ctx, '#252e27', 886, 553, 13, 95);
  rect(ctx, '#242e27', 1135, 588, 13, 91);
  polygon(ctx, '#2a3229', [[587, 597], [604, 601], [608, 640], [570, 631]]);
  polygon(ctx, '#686759', [[718, 493], [763, 500], [745, 520], [704, 514]]);
}

function street(ctx, night = false) {
  sky(ctx, night ? '#183b46' : '#245a68', night ? '#a26344' : '#db8156', 392);
  haze(ctx, 758, 310, 285, night ? 'rgba(169,158,103,.23)' : 'rgba(248,214,150,.49)');
  polygon(ctx, '#646958', [[0, 324], [154, 272], [318, 292], [531, 254], [683, 278], [853, 262], [1000, 296], [1280, 284], [1280, 490], [0, 490]]);
  polygon(ctx, '#4d564c', [[0, 340], [215, 308], [399, 325], [578, 301], [722, 326], [912, 309], [1088, 334], [1280, 311], [1280, 541], [0, 541]]);
  polygon(ctx, '#303832', [[0, 438], [598, 371], [686, 374], [1280, 452], [1280, 720], [0, 720]]);
  polygon(ctx, '#55574a', [[0, 547], [591, 380], [603, 380], [262, 720], [0, 720]]);
  polygon(ctx, '#666354', [[696, 381], [1280, 543], [1280, 720], [1007, 720], [686, 380]]);
  polygon(ctx, '#3c3e34', [[262, 720], [603, 380], [686, 380], [1007, 720]]);
  polygon(ctx, '#79745b', [[652, 560], [671, 560], [706, 655], [677, 655]]);
  polygon(ctx, '#706b53', [[640, 494], [651, 494], [663, 537], [649, 537]]);
  polygon(ctx, '#756a54', [[0, 551], [597, 380], [600, 382], [0, 565]]);
  polygon(ctx, '#8b7b63', [[696, 382], [1280, 545], [1280, 556], [692, 384]]);

  for (const [x, y, width, height, face, shade] of [
    [438, 281, 80, 122, '#5d5e51', '#3e473c'], [916, 267, 101, 156, '#535549', '#393e32'],
    [306, 226, 145, 215, '#454a3f', '#333b32'], [1004, 179, 185, 282, '#4c4a3e', '#333a31'],
    [0, 123, 336, 381, '#353d33', '#252e27'], [1159, 77, 185, 422, '#4f4b3b', '#30382b'],
  ]) {
    const inward = x < WIDTH / 2 ? 1 : -1;
    const edge = inward === 1 ? x + width : x;
    rect(ctx, face, x, y, width, height);
    polygon(ctx, shade, [[edge, y], [edge + inward * 38, y + 23],
      [edge + inward * 38, y + height - 23], [edge, y + height]]);
    rect(ctx, shade, x, y, width, Math.max(4, height * .028));
    const gap = width / 4;
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 3; row++) {
        const openingX = x + (col + .23) * gap;
        const openingY = y + (.14 + row * .24) * height;
        rect(ctx, '#29312a', openingX, openingY, gap * .49, height * .13);
        rect(ctx, '#72725e', openingX, openingY + height * .13, gap * .49, Math.max(2, height * .011));
      }
    }
  }
  for (const [x, y, scale] of [[523, 420, .48], [854, 493, .94], [286, 563, 1.65]]) {
    rect(ctx, '#303a30', x, y - scale * 186, Math.max(2, 4 * scale), scale * 186);
    polygon(ctx, '#303a30', [[x, y - scale * 184], [x + scale * 37, y - scale * 197],
      [x + scale * 58, y - scale * 194], [x + scale * 38, y - scale * 192], [x, y - scale * 179]]);
  }
  vehicle(ctx, 383, 481, 1.48, '#5b5850');
  vehicle(ctx, 708, 438, .76, '#626654');
}

function vehicle(ctx, x, y, scale, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  polygon(ctx, '#1a221c', [[-28, 12], [132, 13], [121, 24], [-40, 23]]);
  polygon(ctx, color, [[-19, 9], [-19, -10], [4, -18], [18, -36], [78, -38], [103, -17], [126, -12], [132, 7]]);
  polygon(ctx, '#303b33', [[18, -32], [73, -33], [91, -17], [6, -16]]);
  rect(ctx, '#1f2922', -6, 3, 15, 15);
  rect(ctx, '#1f2922', 103, 2, 18, 16);
  rect(ctx, '#8d8464', 127, -6, 6, 4);
  ctx.restore();
}

function figure(ctx, x, y, scale, merchant) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  polygon(ctx, merchant ? '#7b572e' : '#282920', [[-108, 247], [-101, 148], [-76, 80], [-37, 59],
    [-34, 30], [-25, 4], [11, -7], [37, 9], [48, 34], [39, 68], [79, 87], [98, 134], [127, 247]]);
  polygon(ctx, merchant ? '#c59036' : '#3f3c2d', [[-76, 80], [-37, 59], [-20, 91],
    [-24, 152], [-79, 195], [-88, 123]]);
  polygon(ctx, '#4d4a39', [[-25, 5], [11, -7], [38, 9], [43, 26], [18, 22], [-19, 34]]);
  if (merchant) {
    polygon(ctx, '#21291f', [[-33, 18], [30, 13], [54, 27], [42, 34], [-49, 37]]);
    polygon(ctx, '#65604a', [[-37, 65], [-25, 86], [19, 95], [34, 72], [18, 110], [-29, 103]]);
    polygon(ctx, '#74705a', [[-26, 113], [-11, 114], [27, 247], [10, 247]]);
  } else {
    polygon(ctx, '#343729', [[-61, 96], [-108, 135], [-189, 142], [-236, 167], [-219, 180], [-100, 177], [-58, 158]]);
  }
  ctx.restore();
}

function journey(ctx) {
  street(ctx, true);
  polygon(ctx, '#111812', [[0, 0], [1280, 0], [1280, 114], [1137, 81], [214, 81], [0, 167]]);
  polygon(ctx, '#141b15', [[0, 79], [145, 114], [337, 720], [0, 720]]);
  polygon(ctx, '#141b15', [[1216, 83], [1280, 64], [1280, 720], [1050, 720]]);
  polygon(ctx, '#1a221a', [[0, 633], [307, 602], [870, 614], [1280, 685], [1280, 720], [0, 720]]);
  rect(ctx, '#1a211a', 530, 55, 218, 27);
  haze(ctx, 660, 487, 245, 'rgba(194,175,118,.13)');
}

function texture(ctx) {
  let seed = 41;
  for (let i = 0; i < 4300; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const x = seed % WIDTH;
    const y = (seed >>> 12) % HEIGHT;
    rect(ctx, i % 2 ? 'rgba(236,220,172,.08)' : 'rgba(13,20,13,.13)', x, y, 2, 1);
  }
}

/** Paint one fixed shot, with the vanishing point centred on narrow screens. */
export function drawIntroScene(canvas, scene) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 1.5);
  const width = Math.min(1920, Math.round((canvas.clientWidth || WIDTH) * pixelRatio));
  const height = Math.min(1440, Math.round((canvas.clientHeight || HEIGHT) * pixelRatio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  rect(ctx, '#111711', 0, 0, width, height);
  if (scene === 'black' || scene === 'arrival') return;

  const scale = Math.max(width / WIDTH, height / HEIGHT);
  ctx.setTransform(scale, 0, 0, scale, (width - WIDTH * scale) / 2, (height - HEIGHT * scale) / 2);
  if (scene === 'hospital' || scene === 'exit') hospital(ctx);
  else if (scene === 'journey') journey(ctx);
  else {
    street(ctx, scene === 'menu');
    if (scene === 'ambush') figure(ctx, 656, 351, 2.2, false);
    if (scene === 'merchant') figure(ctx, 737, 323, 1.72, true);
  }
  texture(ctx);
  const vignette = ctx.createRadialGradient(642, 339, 110, 642, 339, 742);
  vignette.addColorStop(0, 'transparent');
  vignette.addColorStop(1, 'rgba(7,12,8,.75)');
  rect(ctx, vignette, 0, 0, WIDTH, HEIGHT);
}
