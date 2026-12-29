/**
 * Board selection.
 *
 * The 2.5D board is the intended experience; the flat canvas map is what runs
 * when WebGL is missing or the board fails to start. Both expose the same
 * surface, so nothing above this module knows which one it is talking to.
 *
 * The board comes in two shapes, the map and the globe. Each keeps a canvas of its
 * own, so switching is showing one and hiding the other, and both are where the
 * player left them. The globe is built the first time it is asked for: most
 * sessions never turn the map into one, and it is a second set of geometry.
 */

import { createFlatMap } from "./flat.js";
import { assertNoDatelineCrossing } from "./build.js";
import { enforceMinimumSize } from "./minsize.js";
import { createScene, webglAvailable } from "./scene.js";

/**
 * @param {HTMLCanvasElement} canvas
 * @param {HTMLElement} labelHost
 * @param {Array<{name: string, label: string, geometry: object}>} countries
 * @returns {{board: object, degraded: boolean}}
 */
export function createBoard(canvas, labelHost, countries) {
  // Both boards draw and pick against the same countries, so the size floor is
  // applied once here rather than by each of them.
  const sized = enforceMinimumSize(countries);

  const crossers = assertNoDatelineCrossing(sized);
  if (crossers.length) {
    // Not fatal: such a polygon draws as a band across the map, which reads as a
    // rendering fault unless the data is named as the cause.
    console.warn(`Countries crossing the antimeridian will render as bands: ${crossers.join(", ")}`);
  }

  if (webglAvailable()) {
    try {
      const map = createScene(canvas, labelHost, sized);
      return { board: withGlobe(map, canvas, labelHost, countries), degraded: false };
    } catch (error) {
      console.error("The 2.5D board failed to start, falling back to the flat map:", error);
    }
  }
  return { board: createFlatMap(canvas, sized), degraded: true };
}

/**
 * The map, able to turn into a globe and back.
 *
 * Paints and handlers go to both shapes, so whichever is hidden is already up to
 * date when it is shown again. The view belongs to the map alone.
 */
function withGlobe(map, canvas, labelHost, countries) {
  let globe = null;
  let globeCanvas = null;
  let shown = map;
  let painted = null;
  let hoverHandler = null;
  let selectHandler = null;

  function buildGlobe() {
    const surface = document.createElement("canvas");
    surface.className = "board";
    canvas.after(surface);
    try {
      const sized = enforceMinimumSize(countries, { globe: true });
      globe = createScene(surface, labelHost, sized, { globe: true });
      globeCanvas = surface;
    } catch (error) {
      surface.remove();
      throw error;
    }
    globe.onHover(hoverHandler);
    globe.onSelect(selectHandler);
    if (painted) globe.paint(...painted);
  }

  return {
    resize: () => shown.resize(),

    paint(...args) {
      painted = args;
      map.paint(...args);
      globe?.paint(...args);
    },

    setView: (view, options) => map.setView(view, options),
    getView: () => map.getView(),

    /** Show the globe or the map. Returns whether the globe is what is on screen. */
    setGlobe(on) {
      if (on && !globe) {
        try {
          buildGlobe();
        } catch (error) {
          console.error("The globe failed to start, staying on the map:", error);
          return false;
        }
      }
      const next = on ? globe : map;
      if (next !== shown) {
        shown.setShown(false);
        next.setShown(true);
        shown = next;
      }
      return on;
    },

    isGlobe: () => shown !== map,

    onHover(handler) {
      hoverHandler = handler;
      map.onHover(handler);
      globe?.onHover(handler);
    },

    onSelect(handler) {
      selectHandler = handler;
      map.onSelect(handler);
      globe?.onSelect(handler);
    },

    dispose() {
      // The map's canvas outlives its board, so it is handed back visible.
      canvas.hidden = false;
      map.dispose();
      globe?.dispose();
      globeCanvas?.remove();
    },
  };
}
