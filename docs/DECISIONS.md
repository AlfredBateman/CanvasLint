# Decisions

## Interception coverage (S3, O6)

`src/inject/index.ts` runs as a manifest content script with `"world": "MAIN"`, `"run_at": "document_start"`, `all_frames: false` (Chrome 111+, so `"minimum_chrome_version": "111"`). There is no lazy injection, no `<script>` tag and no web-accessible resource.

Coverage comes from enumerating `Object.getOwnPropertyNames()` of `CanvasRenderingContext2D.prototype` and `OffscreenCanvasRenderingContext2D.prototype`, so it follows the browser. The lists below are what Playwright's bundled Chromium 156 exposes. Both prototypes are identical except that `drawFocusIfNeeded` exists only on `CanvasRenderingContext2D`.

**Methods, recorded as `{ method, args }`:**
`arc`, `arcTo`, `beginPath`, `bezierCurveTo`, `clearRect`, `clip`, `closePath`, `drawFocusIfNeeded`, `ellipse`, `fill`, `fillRect`, `fillText`, `lineTo`, `moveTo`, `putImageData`, `quadraticCurveTo`, `rect`, `reset`, `resetTransform`, `rotate`, `roundRect`, `scale`, `setLineDash`, `setTransform`, `stroke`, `strokeRect`, `strokeText`, `transform`, `translate`

**Methods wrapped by hand:**
- `drawImage`: recorded as `drawImage:3` / `:5` / `:9` by argument count
- `save` / `restore`: carry `saveDepthAfter`; `restore` also carries `stackDrift`. `reset` clears the depth counter.

**Read-only methods (denylist):** the call is recorded with `readOnly: true`, the page gets the native return value, and replay skips it.
`createConicGradient`, `createImageData`, `createLinearGradient`, `createPattern`, `createRadialGradient`, `getContextAttributes`, `getImageData`, `getLineDash`, `getTransform`, `isContextLost`, `isPointInPath`, `isPointInStroke`, `measureText`

**Setters, recorded as `{ method: 'set:<name>', value }`:**
`direction`, `fillStyle`, `filter`, `font`, `fontKerning`, `fontStretch`, `fontVariantCaps`, `globalAlpha`, `globalCompositeOperation`, `imageSmoothingEnabled`, `imageSmoothingQuality`, `lang`, `letterSpacing`, `lineCap`, `lineDashOffset`, `lineJoin`, `lineWidth`, `miterLimit`, `shadowBlur`, `shadowColor`, `shadowOffsetX`, `shadowOffsetY`, `strokeStyle`, `textAlign`, `textBaseline`, `textRendering`, `wordSpacing`

**`getContext`** on `HTMLCanvasElement.prototype` and `OffscreenCanvas.prototype` is wrapped. A 2D context's effective `alpha`, `willReadFrequently`, `desynchronized` and `colorSpace` (read with the native `getContextAttributes`) are kept for that canvas. `webgl`, `webgl2`, `webgpu` and `bitmaprenderer` contexts come back untouched, and none of their prototypes are wrapped.

**`CANVAS_META`** is posted once per canvas, just before its first recorded command (not at `getContext`), with: `canvasId`, `kind`, bitmap `width`/`height`, `clientWidth`/`clientHeight` (or `null` for an `OffscreenCanvas` or a detached canvas), `devicePixelRatio` and the context attributes. Sending it at the first draw keeps pages that call `getContext` but never draw from waking the worker, and it reads the size after the usual resize-for-DPR. The worker keeps the list per tab: `WORKER_SNAPSHOT.canvases` keeps it across a hard reset and clears it on navigation. Later resizes are not tracked.

**Not covered:**
- Getters: reads such as `ctx.fillStyle` are not recorded. Neither is the getter-only `canvas`.
- `Path2D` construction (S4)
- Contexts inside workers, including `transferControlToOffscreen()`
- Iframes (`all_frames: false`)

**Replay:** it only knows the typed variants in `src/types/canvas-commands.ts`. Newly captured methods and setters such as `roundRect`, `reset` and `set:filter` are recorded but replay as `unknown-command` warnings (S14).
