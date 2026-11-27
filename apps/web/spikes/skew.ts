// Spike: does Tesseract's rotateAuto (deskew) improve accuracy on slightly tilted scans enough to
// justify re-aligning the text layer it produces?

import { cer, engine, syntheticPage, toPng } from './shared';

window.spike = {
  async run(skews: number[], seeds: number[]) {
    const [worker] = await engine(1);
    if (!worker) throw new Error('no worker');
    const rows = [];
    for (const skewDeg of skews) {
      for (const seed of seeds) {
        const { canvas, truth } = syntheticPage({ seed, dpi: 300, skewDeg, noise: 0.002 });
        const image = await toPng(canvas);
        const plain = await worker.recognize(image, {}, { text: true });
        const auto = await worker.recognize(image, { rotateAuto: true }, { text: true });
        rows.push({
          skewDeg,
          seed,
          cerPlain: +cer(plain.data.text, truth).toFixed(4),
          cerAuto: +cer(auto.data.text, truth).toFixed(4),
          detectedDeg: +(((auto.data.rotateRadians ?? 0) * 180) / Math.PI).toFixed(2),
        });
      }
    }
    await worker.terminate();
    return rows;
  },
};
