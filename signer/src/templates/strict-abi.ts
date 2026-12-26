// ABI decoding that accepts only the canonical encoding. The routers read
// their inputs with hand-written assembly that ignores trailing bytes and
// does not check offsets or padding, so a lenient decoder could read one
// thing where the router reads another. Here a value is accepted only if
// encoding it again gives back exactly the bytes that were read: no trailing
// bytes, no unusual offsets, no dirty padding.

import {
  decodeAbiParameters,
  encodeAbiParameters,
  type AbiParameter,
  type DecodeAbiParametersReturnType,
  type Hex,
} from "viem";

export function decodeCanonical<const P extends readonly AbiParameter[]>(
  parameters: P,
  data: Hex,
): DecodeAbiParametersReturnType<P> | undefined {
  let values: DecodeAbiParametersReturnType<P>;
  try {
    values = decodeAbiParameters(parameters, data);
  } catch {
    return undefined;
  }
  let again: Hex;
  try {
    again = encodeAbiParameters(parameters, values as never);
  } catch {
    return undefined;
  }
  return again.toLowerCase() === data.toLowerCase() ? values : undefined;
}
