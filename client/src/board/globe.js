/**
 * Bending the board into a globe.
 *
 * The board is an equirectangular map, so board coordinates are longitude and
 * latitude under a fixed scale. Everything build.js makes in board space -- the
 * plates, their shaded walls, the shadow, the borders, the water texture -- can
 * therefore be wrapped onto a sphere as it stands, and the globe comes out in the
 * board's own style because it is the board's own geometry.
 *
 * What the bend cannot do by itself is curve a straight edge. A triangle across
 * Siberia would cut through the sphere as a chord, so geometry is split into
 * pieces small enough to follow the surface before it is wrapped.
 */

import { BufferGeometry, Float32BufferAttribute } from "three";

import { BOARD_WIDTH, PLATE_HEIGHT } from "./build.js";

/** Board units to radians. The same on both axes, which is what makes this work. */
const RADIANS = (2 * Math.PI) / BOARD_WIDTH;

/** One board unit at the equator is one unit of arc, so both boards share a scale. */
export const GLOBE_RADIUS = 1 / RADIANS;

/**
 * How much of the board's plate height the globe keeps. The full height is a
 * twentieth of the radius, and at the limb, where a plate is seen side-on,
 * Europe would stand off the sphere like a cog.
 */
export const GLOBE_RELIEF = 0.4;

/** The longest edge the bend leaves whole, in board units: a little over 2.5 degrees. */
const MAX_EDGE = 1.5;

/** How near the board's side edge a border has to run to be the antimeridian. */
const SEAM_TOLERANCE = 0.01;

/** Board coordinates, and a height above the water, to a point in the scene. */
export function bendPoint(x, y, height = 0) {
  const lon = x * RADIANS;
  const lat = y * RADIANS;
  const radius = GLOBE_RADIUS + height;
  return [
    radius * Math.cos(lat) * Math.cos(lon),
    radius * Math.sin(lat),
    -radius * Math.cos(lat) * Math.sin(lon),
  ];
}

/** The board coordinates under a point in the scene, whatever its height. */
export function unbendPoint({ x, y, z }) {
  return [Math.atan2(-z, x) / RADIANS, Math.atan2(y, Math.hypot(x, z)) / RADIANS];
}

/**
 * Wrap a board-space geometry onto the sphere.
 *
 * Consumes the geometry it is given. Material groups survive, and so do vertex
 * colours; normals do not, since nothing in the scene is lit.
 *
 * @param {BufferGeometry} source  x east, y north, z up, in board units
 * @returns {BufferGeometry}
 */
export function bendGeometry(source) {
  const flat = source.index ? source.toNonIndexed() : source;
  const position = flat.getAttribute("position");
  const colour = flat.getAttribute("color");
  const groups = flat.groups.length ? flat.groups : [{ start: 0, count: position.count, materialIndex: 0 }];

  const positions = [];
  const colours = [];
  const result = new BufferGeometry();

  const emit = (vertex) => {
    positions.push(...bendPoint(vertex[0], vertex[1], vertex[2] * GLOBE_RELIEF));
    if (colour) colours.push(vertex[3], vertex[4], vertex[5]);
  };

  /*
   * Halve the longest edge until none is too long. An edge is only ever cut at
   * its middle and only because of its own length, so two triangles sharing one
   * cut it at the same points and no crack opens between them.
   */
  const split = (a, b, c) => {
    const ab = flatDistance(a, b);
    const bc = flatDistance(b, c);
    const ca = flatDistance(c, a);
    const longest = Math.max(ab, bc, ca);
    if (longest <= MAX_EDGE) {
      emit(a);
      emit(b);
      emit(c);
    } else if (longest === ab) {
      const m = middle(a, b);
      split(a, m, c);
      split(m, b, c);
    } else if (longest === bc) {
      const m = middle(b, c);
      split(a, b, m);
      split(a, m, c);
    } else {
      const m = middle(c, a);
      split(a, b, m);
      split(m, b, c);
    }
  };

  const vertexAt = (i) => {
    const vertex = [position.getX(i), position.getY(i), position.getZ(i)];
    if (colour) vertex.push(colour.getX(i), colour.getY(i), colour.getZ(i));
    return vertex;
  };

  for (const group of groups) {
    const start = positions.length / 3;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      split(vertexAt(i), vertexAt(i + 1), vertexAt(i + 2));
    }
    result.addGroup(start, positions.length / 3 - start, group.materialIndex);
  }

  result.setAttribute("position", new Float32BufferAttribute(positions, 3));
  if (colour) result.setAttribute("color", new Float32BufferAttribute(colours, 3));
  result.computeBoundingSphere();
  if (flat !== source) flat.dispose();
  source.dispose();
  return result;
}

function flatDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function middle(a, b) {
  return a.map((value, i) => (value + b[i]) / 2);
}

/**
 * A border class, cut to the same lengths as the plates it outlines so the two
 * follow the sphere together. Still in board space, with each country's segment
 * indices carried over to the pieces.
 *
 * @param {{segments: number[], byCountry: Map<string, number[]>}} border
 */
export function splitBorder({ segments, byCountry }) {
  const pieces = [];
  /** Old segment index -> the first of its pieces; one past the end closes the last. */
  const firstPiece = [];

  for (let i = 0; i < segments.length; i += 4) {
    firstPiece.push(pieces.length / 4);
    const [ax, ay, bx, by] = segments.slice(i, i + 4);
    // A power of two, because the plates halve their edges to get here.
    let count = 1;
    while (Math.hypot(bx - ax, by - ay) / count > MAX_EDGE) count *= 2;
    for (let step = 0; step < count; step++) {
      const from = step / count;
      const to = (step + 1) / count;
      pieces.push(ax + (bx - ax) * from, ay + (by - ay) * from, ax + (bx - ax) * to, ay + (by - ay) * to);
    }
  }
  firstPiece.push(pieces.length / 4);

  const owned = new Map();
  for (const [name, indices] of byCountry) {
    const list = [];
    for (const index of indices) {
      for (let piece = firstPiece[index]; piece < firstPiece[index + 1]; piece++) list.push(piece);
    }
    owned.set(name, list);
  }
  return { segments: pieces, byCountry: owned };
}

/**
 * Drop the edges that run along the antimeridian.
 *
 * The dataset cuts Russia and Fiji there so a flat map can be drawn. On a sphere
 * the two halves meet again, and the cut would show as a coastline through dry
 * land.
 */
export function withoutSeam({ segments, byCountry }) {
  const kept = [];
  const moved = new Map();
  const onSeam = (x) => Math.abs(x) > BOARD_WIDTH / 2 - SEAM_TOLERANCE;

  for (let i = 0; i < segments.length; i += 4) {
    if (onSeam(segments[i]) && onSeam(segments[i + 2])) continue;
    moved.set(i / 4, kept.length / 4);
    kept.push(segments[i], segments[i + 1], segments[i + 2], segments[i + 3]);
  }

  const owned = new Map();
  for (const [name, indices] of byCountry) {
    owned.set(
      name,
      indices.filter((index) => moved.has(index)).map((index) => moved.get(index))
    );
  }
  return { segments: kept, byCountry: owned };
}

/** Where a plate's top sits above the water once it is on the globe. */
export const GLOBE_PLATE_HEIGHT = PLATE_HEIGHT * GLOBE_RELIEF;

/**
 * Let the water turn deep toward the limb.
 *
 * The flat sea runs out into deep blue past the map's edges. A sphere has no
 * edges, but it has a horizon, and the same colours falling away toward it are
 * what keep an unlit ball from reading as a disc. Only the water is touched: a
 * country's fill is its score.
 *
 * @param {import("three").MeshBasicMaterial} material
 * @param {import("three").Color} deep
 */
export function deepenLimb(material, deep) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.limbColour = { value: deep };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLimbNormal;\nvarying vec3 vLimbView;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vLimbNormal = normalMatrix * normal;
        vLimbView = -mvPosition.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 limbColour;\nvarying vec3 vLimbNormal;\nvarying vec3 vLimbView;"
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float limb = 1.0 - max(0.0, dot(normalize(vLimbNormal), normalize(vLimbView)));
        diffuseColor.rgb = mix(diffuseColor.rgb, limbColour, 0.75 * smoothstep(0.35, 1.0, limb));`
      );
  };
}
