# Recording file format (schemaVersion 1)

One canvas's frames, saved by **Export** in the panel header and opened by **Import**. Code: `src/types/recording.ts` (format, validator), `src/panel/offline.ts` (offline viewing).

**File:** UTF-8 JSON, gzip-compressed with the browser's `CompressionStream('gzip')`, named `canvaslint-canvas<canvasId>-<YYYYMMDDTHHMMSSZ>.json.gz`. Import also accepts the same JSON uncompressed (hand-written fixtures). Only the canvas selected when exporting is written, with the frames the worker still holds (at most 10,000 frames / ~32 MiB, see `docs/DECISIONS.md`).

```jsonc
{
  "schemaVersion": 1,
  "exportedAt": "2026-10-18T12:00:00.000Z",
  "canvas": {                      // CanvasMeta, as captured at the canvas's first draw
    "canvasId": 3, "kind": "HTMLCanvasElement" | "OffscreenCanvas",
    "width": 200, "height": 100,               // bitmap size: the replay canvas has this size
    "clientWidth": 200, "clientHeight": 100,   // or null
    "devicePixelRatio": 1,
    "contextAttributes": { "alpha": true, "willReadFrequently": false, "desynchronized": false, "colorSpace": "srgb" } // or null
  },
  "assets": { "<refId>": "data:image/png;base64,…" },   // each image URL once, not per frame
  "frames": [
    { "id": 7, "timestamp": 1.5, "truncated": true /* optional */, "commands": [
      { "method": "fillRect", "args": [0, 0, 10, 10] },
      { "method": "set:fillStyle", "value": "#f00" },
      { "method": "drawImage:3", "args": [{ "__type": "SerializedRef", "refId": "<refId>", "originalType": "HTMLImageElement" }, 1, 2] }
    ] }
  ]
}
```

- **Frames:** consecutive ids, oldest first. `timestamp` is `performance.now()` of the frame's first command. `truncated` marks a frame cut by the history's byte cap.
- **Commands** are the panel's `CanvasCommand`s (`src/types/canvas-commands.ts`): `{ method, args }`, or `{ method: "set:<prop>", value }`. `drawImage` is `drawImage:3|5|9` by argument count. Arguments are numbers, strings, booleans, `null` (JSON turns `undefined` and `NaN` into `null`), number arrays, or a ref `{ __type, refId, originalType }` standing for an object that cannot be serialized (image, gradient, `Path2D`, `ImageData`). Methods and setters replay does not know yet (`roundRect`, `set:fontKerning`, …) are kept and listed; replay reports them as unknown.
- **Assets:** `refId` → the image `src` the page used.

## Reading a file is a trust boundary

`readRecording` rejects, with a message the panel shows as is:

| Check | Rule |
|---|---|
| Size | At most 64 MiB **decompressed**, enforced while decompressing (a gzip bomb is cut off), also for an uncompressed file. |
| Version | `schemaVersion` must be `1`; any other value names the version found and the one supported. |
| Commands | Every command: only the keys `method` + `args`/`value`; method name matches `^[A-Za-z][A-Za-z0-9]*(:[A-Za-z0-9]+)?$`; for the methods and setters replay handles, argument count and kinds are checked per signature (finite numbers, strings, booleans, number arrays, valid refs); for any other method, at most 24 plain-data arguments. The error names the frame and command index. |
| Refs | Only `__type`, `refId` (≤ 64 chars), `originalType` (≤ 64 chars). |
| Canvas | Bitmap 1–16384 per side and at most 32 Mpx, finite client size, `devicePixelRatio` in (0, 16], known context attributes. |
| Frames | At least one; ids consecutive; no unknown keys. |
| Asset URLs | Kept only if `data:image/(png\|jpeg\|gif\|webp\|avif\|bmp\|svg+xml)`. Every other URL (`http(s):`, `blob:`, `file:`, `chrome-extension:`, `javascript:`, `data:text/html`, …) is dropped, so opening a file never makes the panel fetch anything. The panel banner says how many were dropped; those draws replay as "cannot restore" warnings. |

The result is rebuilt from the known fields; unknown top-level, canvas and frame keys are ignored.

## Limits

- Export keeps remote image URLs as they were captured; they are dropped on import, so an image the page loaded from a URL only replays from a file if it was inline (`data:`).
- A recording whose JSON exceeds Chrome's 64 MiB `runtime.Port` message limit may never arrive from the worker (not tested; the history cap makes it unlikely).
- Gradient, pattern, `Path2D` and `ImageData` refs replay as warnings, as live (S4, S14).
