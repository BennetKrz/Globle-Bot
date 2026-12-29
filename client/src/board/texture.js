/**
 * The board's surfaces, drawn procedurally.
 *
 * Every texture is generated into a canvas at startup, so the bundle carries no
 * image files and the activity makes no asset request its content policy could
 * refuse.
 *
 * The sea is one non-repeating texture the size of the whole water plane. That
 * is what lets it carry cartography rather than just material: it is drawn in
 * board coordinates, so a meridian lands on its meridian and the shelf lands on
 * its coast. The plane reaches past the map on every side and the texture
 * dissolves into the backdrop across that margin, which is what leaves the world
 * floating instead of sitting on a rectangle.
 */

import { CanvasTexture, SRGBColorSpace } from "three";

import { BOARD_HEIGHT, BOARD_WIDTH, project } from "./build.js";

const SEA_WIDTH = 2048;
const SEA_HEIGHT = 1024;

/** A canvas of uniform random grey: one octave of value noise. */
function noiseTile(width, height, wrap) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const value = Math.random() * 255;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  // A globe's texture meets itself at the antimeridian, so the last column
  // repeats the first and the noise runs through the join.
  if (wrap) {
    for (let row = 0; row < height; row++) {
      const start = row * width * 4;
      const end = start + (width - 1) * 4;
      data[end] = data[end + 1] = data[end + 2] = data[start];
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Wash octaves of value noise over the target in soft light, coarsest first.
 *
 * Coarse octaves upscale through the canvas's own filtering into cloudy
 * mottling; an octave near the target's resolution reads as tooth. Soft light
 * keeps every octave centred on the base colour instead of greying it out.
 */
function mottle(ctx, width, height, octaves, wrap) {
  ctx.save();
  ctx.globalCompositeOperation = "soft-light";
  for (const { cells, alpha } of octaves) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(noiseTile(cells[0], cells[1], wrap), 0, 0, width, height);
  }
  ctx.restore();
}

function canvasOf(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function toTexture(canvas) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Meridians and parallels, with the equator picked out and the tropics dashed. */
function graticule(ctx, line, toX, toY, globe) {
  ctx.save();
  ctx.strokeStyle = line;

  ctx.lineWidth = 1.4;
  ctx.beginPath();
  // The antimeridian is the flat map's edge, and an ordinary meridian on a globe.
  const last = globe ? 180 : 160;
  for (let lon = -last; lon <= last; lon += 20) {
    ctx.moveTo(toX(lon), 0);
    ctx.lineTo(toX(lon), SEA_HEIGHT);
  }
  for (let lat = -80; lat <= 80; lat += 20) {
    if (lat === 0) continue;
    ctx.moveTo(0, toY(lat));
    ctx.lineTo(SEA_WIDTH, toY(lat));
  }
  ctx.stroke();

  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, toY(0));
  ctx.lineTo(SEA_WIDTH, toY(0));
  ctx.stroke();

  ctx.setLineDash([16, 14]);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (const lat of [23.44, -23.44, 66.56, -66.56]) {
    ctx.moveTo(0, toY(lat));
    ctx.lineTo(SEA_WIDTH, toY(lat));
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * The shelf of shallow water every coast stands in: a wide band of turquoise, a
 * brighter one inside it, and a line of foam against the land.
 *
 * The bands are strokes on the coastline rather than a blurred silhouette. A
 * stroke holds one flat colour out to a fixed width and then stops, which is
 * what makes the water read as a drawn shelf; a blur wide enough to cover the
 * same ground reads as a glow around the continents instead. Each band still
 * takes a small blur, but only enough to keep its outer edge from crawling.
 *
 * Widest first, so each band covers the inside of the one before it. A stroke is
 * centred on the line it follows, so half of every band falls inland, where the
 * country plates cover it.
 *
 * The segments arrive unordered and each is stroked as its own two-point
 * subpath, so the caps are the only thing joining one to the next. Round is the
 * cap that does it without leaving a notch on the outside of a bend.
 */
function shoreBands(ctx, segments, bands, toPoint) {
  const coast = new Path2D();
  for (let i = 0; i < segments.length; i += 4) {
    const from = toPoint([segments[i], segments[i + 1]]);
    const to = toPoint([segments[i + 2], segments[i + 3]]);
    coast.moveTo(from[0], from[1]);
    coast.lineTo(to[0], to[1]);
  }

  ctx.save();
  ctx.lineCap = "round";
  for (const { colour, width, blur } of bands) {
    ctx.filter = `blur(${blur}px)`;
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke(coast);
  }
  ctx.restore();
}

/** Rows of latitude the globe's shelf is stroked in, as a count over the texture. */
const SHORE_ROWS = 60;

/**
 * The same shelf for a texture that will be wrapped onto a sphere.
 *
 * Wrapping pinches the texture's width toward the poles, and a shelf stroked
 * evenly would come out as a sliver along Greenland's sides. So the coast is
 * stroked row by row, each row stretched sideways by what the wrap is about to
 * take back. It is also drawn once more past either side, so the shelf carries
 * across the antimeridian.
 */
function wrappedShoreBands(ctx, segments, bands, toPoint) {
  const rows = new Map();
  for (let i = 0; i < segments.length; i += 4) {
    const from = toPoint([segments[i], segments[i + 1]]);
    const to = toPoint([segments[i + 2], segments[i + 3]]);
    const row = Math.floor(((from[1] + to[1]) / 2 / SEA_HEIGHT) * SHORE_ROWS);
    if (!rows.has(row)) {
      const latitude = (0.5 - (row + 0.5) / SHORE_ROWS) * Math.PI;
      rows.set(row, { stretch: 1 / Math.max(0.1, Math.cos(latitude)), path: new Path2D() });
    }
    const { stretch, path } = rows.get(row);
    for (const shift of [-SEA_WIDTH, 0, SEA_WIDTH]) {
      path.moveTo((from[0] + shift) / stretch, from[1]);
      path.lineTo((to[0] + shift) / stretch, to[1]);
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  for (const { colour, width, blur } of bands) {
    // One layer per band, blurred as a whole: blurring row by row would leave
    // the rows' own ends showing.
    const layer = canvasOf(SEA_WIDTH, SEA_HEIGHT);
    const pen = layer.getContext("2d");
    pen.lineCap = "round";
    pen.strokeStyle = colour;
    pen.lineWidth = width;
    for (const { stretch, path } of rows.values()) {
      pen.setTransform(stretch, 0, 0, 1, 0, 0);
      pen.stroke(path);
    }
    ctx.filter = `blur(${blur}px)`;
    // The copies either side give the blur something to read past the edges.
    for (const shift of [-SEA_WIDTH, 0, SEA_WIDTH]) ctx.drawImage(layer, shift, 0);
  }
  ctx.restore();
}

/**
 * Dissolve the outer margin into the backdrop.
 *
 * Four bands rather than one radial fade, so the map keeps its full water on
 * every side and only the margin goes. The last stop is the backdrop's own
 * colour, which is what makes the plane's edge impossible to find.
 */
function dissolve(ctx, backdrop, marginX, marginY) {
  const bands = [
    [0, 0, 0, marginY, SEA_WIDTH, marginY],
    [0, SEA_HEIGHT, 0, SEA_HEIGHT - marginY, SEA_WIDTH, marginY],
    [0, 0, marginX, 0, marginX, SEA_HEIGHT],
    [SEA_WIDTH, 0, SEA_WIDTH - marginX, 0, marginX, SEA_HEIGHT],
  ];

  for (const [x0, y0, x1, y1, w, h] of bands) {
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    gradient.addColorStop(0, backdrop);
    gradient.addColorStop(0.45, hexToRgba(backdrop, 0.55));
    gradient.addColorStop(1, hexToRgba(backdrop, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), w, h);
  }
}

function hexToRgba(hex, alpha) {
  const value = parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/**
 * The water, in map coordinates.
 *
 * @param {object} options
 * @param {number} options.margin  board units of water past the map on each side
 * @param {boolean} [options.globe]  the texture is for a sphere: it has to meet
 *   itself at the sides, and it has no edges to run deep or dissolve toward
 * @param {number[]} options.coast  coastline as `[x1, y1, x2, y2, …]` in board space
 * @param {{sea: string, mid: string, deep: string, shelf: string, shallow: string,
 *   foam: string, line: string, backdrop: string}} options.colours
 * @returns {CanvasTexture}
 */
export function seaTexture({ margin, globe = false, coast, colours }) {
  const width = BOARD_WIDTH + margin * 2;
  const height = BOARD_HEIGHT + margin * 2;
  const toPoint = ([x, y]) => [
    ((x + width / 2) / width) * SEA_WIDTH,
    ((height / 2 - y) / height) * SEA_HEIGHT,
  ];
  const toX = (lon) => toPoint(project([lon, 0]))[0];
  const toY = (lat) => toPoint(project([0, lat]))[1];

  const canvas = canvasOf(SEA_WIDTH, SEA_HEIGHT);
  const ctx = canvas.getContext("2d");

  // Open water holds one colour across the map and only turns deep as it runs
  // out past the edges. Grading it from the middle instead would read as a
  // spotlight on the equator, and it would fight the shelf for the job of saying
  // where the water gets shallow.
  const depth = ctx.createRadialGradient(
    SEA_WIDTH / 2,
    SEA_HEIGHT / 2,
    SEA_HEIGHT * 0.1,
    SEA_WIDTH / 2,
    SEA_HEIGHT / 2,
    SEA_WIDTH * 0.7
  );
  depth.addColorStop(0, colours.sea);
  depth.addColorStop(0.6, colours.sea);
  depth.addColorStop(0.84, colours.mid);
  depth.addColorStop(1, colours.deep);
  ctx.fillStyle = globe ? colours.sea : depth;
  ctx.fillRect(0, 0, SEA_WIDTH, SEA_HEIGHT);

  // Lighter than the mottling a realistic sea would take. The water carries a
  // saturated flat colour, and noise heavy enough to read as surface detail
  // takes the saturation back out of it.
  mottle(ctx, SEA_WIDTH, SEA_HEIGHT, [
    { cells: [6, 3], alpha: 0.14 },
    { cells: [22, 11], alpha: 0.1 },
    { cells: [90, 45], alpha: 0.07 },
  ], globe);

  graticule(ctx, colours.line, toX, toY, globe);
  const drawShore = globe ? wrappedShoreBands : shoreBands;
  drawShore(
    ctx,
    coast,
    [
      { colour: colours.shelf, width: 50, blur: 4 },
      { colour: colours.shallow, width: 22, blur: 2.5 },
      { colour: colours.foam, width: 6, blur: 1 },
    ],
    toPoint
  );
  if (!globe) {
    dissolve(
      ctx,
      colours.backdrop,
      (margin / width) * SEA_WIDTH * 1.15,
      (margin / height) * SEA_HEIGHT * 1.15
    );
  }

  return toTexture(canvas);
}

/**
 * What sits behind everything: one soft pool of light the world floats in.
 *
 * Stretched over the frame rather than fitted to it, so the shape of the pool
 * follows the shape Discord gives the activity.
 *
 * Three stops rather than two. A straight fade from a saturated centre to a near
 * black corner passes through grey on the way, and the middle of that fade is
 * most of the frame.
 *
 * @param {string} inner
 * @param {string} mid
 * @param {string} outer
 * @returns {CanvasTexture}
 */
export function backdropTexture(inner, mid, outer) {
  const size = 512;
  const canvas = canvasOf(size, size);
  const ctx = canvas.getContext("2d");

  const glow = ctx.createRadialGradient(size / 2, size * 0.44, 0, size / 2, size * 0.44, size * 0.72);
  glow.addColorStop(0, inner);
  glow.addColorStop(0.48, mid);
  glow.addColorStop(1, outer);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  return toTexture(canvas);
}
