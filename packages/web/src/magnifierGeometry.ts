export const MAGNIFIER_MIN_ZOOM = 2
export const MAGNIFIER_MAX_ZOOM = 4
export const MAGNIFIER_ZOOM_STEP = 0.5
export const MAGNIFIER_KEY_STEP = 16

export type MagnifierPoint = {
  x: number
  y: number
}

export type MagnifierStage = {
  width: number
  height: number
  lensSize: number
}

export type MagnifierTransform = {
  translateX: number
  translateY: number
  scale: number
}

export function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return MAGNIFIER_MIN_ZOOM
  return Math.min(MAGNIFIER_MAX_ZOOM, Math.max(MAGNIFIER_MIN_ZOOM, zoom))
}

export function clampFocus(
  focus: MagnifierPoint,
  stage: MagnifierStage,
): MagnifierPoint {
  return {
    x: Math.min(stage.width, Math.max(0, focus.x)),
    y: Math.min(stage.height, Math.max(0, focus.y)),
  }
}

export function lensTopLeft(
  focus: MagnifierPoint,
  stage: MagnifierStage,
): MagnifierPoint {
  const clamped = clampFocus(focus, stage)
  const half = stage.lensSize / 2
  return {
    x: clampAxis(clamped.x - half, stage.width - stage.lensSize),
    y: clampAxis(clamped.y - half, stage.height - stage.lensSize),
  }
}

export function magnifiedTransform(
  focus: MagnifierPoint,
  stage: MagnifierStage,
  zoom: number,
): MagnifierTransform {
  const scale = clampZoom(zoom)
  const clamped = clampFocus(focus, stage)
  const lens = lensTopLeft(clamped, stage)
  const half = stage.lensSize / 2
  return {
    translateX: lens.x + half - clamped.x * scale,
    translateY: lens.y + half - clamped.y * scale,
    scale,
  }
}

export function moveFocus(
  focus: MagnifierPoint,
  deltaX: number,
  deltaY: number,
  stage: MagnifierStage,
): MagnifierPoint {
  return clampFocus({ x: focus.x + deltaX, y: focus.y + deltaY }, stage)
}

function clampAxis(value: number, upperBound: number): number {
  return Math.min(Math.max(0, upperBound), Math.max(0, value))
}
