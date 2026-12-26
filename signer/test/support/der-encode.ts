// An independent DER encoder for test signatures: SEQUENCE { INTEGER r, INTEGER s },
// written from X.690, so that the parser under test is not checked against itself.

export function encodeDerSignature(r: bigint, s: bigint): Uint8Array {
  const body = [...derInteger(r), ...derInteger(s)];
  return new Uint8Array([0x30, body.length, ...body]);
}

function derInteger(value: bigint): number[] {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  const bytes = Buffer.from(hex, "hex");
  const content = (bytes[0] as number) & 0x80 ? [0, ...bytes] : [...bytes];
  return [0x02, content.length, ...content];
}
