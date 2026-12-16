// Depth includes bevels and printed faces; pitch must exceed thickness.
export const D = Object.freeze({
  width: 2.42,
  height: 3.7,
  cardWidth: 2.16,
  cardHeight: 2.16 * 523 / 375,
  cardRadius: 0.12,
  thickness: 0.009,
  pitch: 0.0105,
  foilHalfDepth: 0.088,
  seamY: 1.61,
  mouthDepth: 0.09,
  stackY: -0.06,
  count: 12,
  extractionDistance: 3.5,
});

export const stackEnvelope = (count = D.count) => (count - 1) * D.pitch + D.thickness;
export const stackFront = (count = D.count) => (count - 1) * D.pitch / 2;

export const PACK_ATLAS = Object.freeze({ face: 1024, width: 2048, height: 1536 });
