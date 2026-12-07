"use client";
import { useState } from "react";

/** For print files that were cut to the case shape: fills every cut/empty area with the
 *  nearest design colour, so the machine never prints black slivers at the cut lines. */
export function FullPrintButton({ src, fileName }: { src: string; fileName: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function run() {
    setBusy(true); setErr("");
    try {
      const blob = await (await fetch(src)).blob();
      const bmp = await createImageBitmap(blob);
      const W = bmp.width, H = bmp.height, N = W * H;
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const c = cv.getContext("2d", { willReadFrequently: true })!;
      c.drawImage(bmp, 0, 0);
      const img = c.getImageData(0, 0, W, H), d = img.data;

      // Multi-source flood: every see-through pixel copies the colour of the nearest design pixel.
      const done = new Uint8Array(N), queue = new Int32Array(N); let head = 0, tail = 0;
      for (let i = 0; i < N; i++) if (d[i * 4 + 3] >= 128) { done[i] = 1; d[i * 4 + 3] = 255; queue[tail++] = i; }
      if (!tail) throw new Error("This print file is empty.");
      while (head < tail) {
        const i = queue[head++], x = i % W;
        const spread = (k: number) => {
          if (done[k]) return;
          done[k] = 1; const a = i * 4, b = k * 4;
          d[b] = d[a]; d[b + 1] = d[a + 1]; d[b + 2] = d[a + 2]; d[b + 3] = 255;
          queue[tail++] = k;
        };
        if (x > 0) spread(i - 1); if (x < W - 1) spread(i + 1);
        if (i >= W) spread(i - W); if (i < N - W) spread(i + W);
      }
      c.putImageData(img, 0, 0);
      const out: Blob = await new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("Could not make the file."))), "image/png"));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(out); a.download = `${fileName}-full.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) { setErr((e as Error).message || "That didn't work."); }
    setBusy(false);
  }

  return (
    <>
      <button className="btn-ghost block" disabled={busy} onClick={run}>{busy ? "Making full picture…" : "Download full picture (no cut-outs)"}</button>
      {err && <p className="error">{err}</p>}
    </>
  );
}
