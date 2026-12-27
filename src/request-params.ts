/**
 * Dependency-free request body parameter inheritance helper.
 *
 * Layer precedence (low -> high):
 *   1. channelParams (`extraFields` on provider, default-only unless client omitted)
 *   2. modelParams (`defaultParams` on `channel/model`, default or override)
 *   3. targetParams (`params` on route alias target, default or override)
 *   4. Client request body (preserved unless a layer sets `paramMode: 'override'`)
 *
 * Core routing/message keys are always protected from accidental overwrite.
 */

export type ParameterMergeMode = 'default' | 'override';

export interface RouteParameterLayers {
  channelParams?: Record<string, unknown>;
  modelParams?: Record<string, unknown>;
  modelParamMode?: ParameterMergeMode;
  targetParams?: Record<string, unknown>;
  targetParamMode?: ParameterMergeMode;
}

const PROTECTED_KEYS = new Set(['model', 'messages', 'input', 'stream']);

function hasEntries(obj: Record<string, unknown> | undefined): obj is Record<string, unknown> {
  return obj != null && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length > 0;
}

export function applyRouteParameterLayers(
  rawBody: string,
  layers: RouteParameterLayers,
): string {
  const hasChannel = hasEntries(layers.channelParams);
  const hasModel = hasEntries(layers.modelParams);
  const hasTarget = hasEntries(layers.targetParams);
  if (!hasChannel && !hasModel && !hasTarget) {
    return rawBody;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return rawBody;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return rawBody;
  }

  const body = parsed as Record<string, unknown>;
  const clientKeys = new Set<string>();
  for (const [k, v] of Object.entries(body)) {
    if (v !== undefined) {
      clientKeys.add(k);
    }
  }

  let mutated = false;

  if (hasChannel) {
    for (const [k, v] of Object.entries(layers.channelParams!)) {
      if (PROTECTED_KEYS.has(k) || clientKeys.has(k)) continue;
      body[k] = v;
      mutated = true;
    }
  }

  if (hasModel) {
    const isOverride = layers.modelParamMode === 'override';
    for (const [k, v] of Object.entries(layers.modelParams!)) {
      if (PROTECTED_KEYS.has(k)) continue;
      if (isOverride || !clientKeys.has(k)) {
        body[k] = v;
        mutated = true;
      }
    }
  }

  if (hasTarget) {
    const isOverride = layers.targetParamMode === 'override';
    for (const [k, v] of Object.entries(layers.targetParams!)) {
      if (PROTECTED_KEYS.has(k)) continue;
      if (isOverride || !clientKeys.has(k)) {
        body[k] = v;
        mutated = true;
      }
    }
  }

  return mutated ? JSON.stringify(body) : rawBody;
}
