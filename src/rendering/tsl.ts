import * as TSL from 'three/tsl';

/** The node functions, without their types: the published ones reject much valid shader code, swizzles above all. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const {
  abs, acos, add, bool, instancedArray, textureLoad, getScreenPosition, getViewPosition, Break, Loop, atan, attribute, cameraFar, cameraNear, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, unpackRGBToNormal, cos, cross, degrees, deltaTime, dFdx, dFdy, diffuseColor, packNormalToRGB, Discard, distance, dot, emissive, exp, float, floor, Fn, fract, frontFacing, fwidth, hash, If, instancedBufferAttribute, instanceIndex, int, ivec2, length, linearDepth, log2, materialEmissive, max, min, mix, mod, mrt, mul, normalGeometry, normalize, normalLocal, normalView, normalWorldGeometry, output, pass, positionGeometry, positionLocal, positionView, positionViewDirection, positionWorld, positionWorldDirection, pow, property, reflect, renderOutput, sample, screenCoordinate, screenUV, select, shadow, sign, sin, smoothstep, sqrt, step, storage, sub, texture, transformNormalToView, uint, uniform, uniformArray, uv, uvec2, varying, vec2, vec3, vec4, velocity, viewportLinearDepth,
} = TSL as unknown as Record<string, any>;
