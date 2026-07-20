import { useId, useRef, useState } from 'react'
import { Crosshair, Minus, Pin, Plus, RotateCcw } from 'lucide-react'
import {
  MAGNIFIER_KEY_STEP,
  MAGNIFIER_MIN_ZOOM,
  MAGNIFIER_ZOOM_STEP,
  clampFocus,
  clampZoom,
  lensTopLeft,
  magnifiedTransform,
  moveFocus,
  type MagnifierPoint,
  type MagnifierStage,
} from './magnifierGeometry.js'

const LENS_INTRINSIC_SIZE_RATIO = 0.24

export interface MagnifierProps {
  label: string
  contentWidth: number
  contentHeight: number
  children: React.ReactNode
}

/**
 * True-magnification inspection surface. The lens re-renders the same source
 * content scaled around the focused point, so what appears inside the lens is
 * the actual underlying figure rather than a decorative overlay. All lens
 * geometry is computed in intrinsic content coordinates and rendered through
 * percentages, which keeps the interaction correct at any rendered size and
 * lets the same surface later host SVG, PNG, or canvas-backed artifacts.
 */
export function Magnifier({
  label,
  contentWidth,
  contentHeight,
  children,
}: MagnifierProps) {
  const stage: MagnifierStage = {
    width: contentWidth,
    height: contentHeight,
    lensSize: Math.round(contentWidth * LENS_INTRINSIC_SIZE_RATIO),
  }
  const stageRef = useRef<HTMLDivElement>(null)
  const instructionsId = useId()
  const [active, setActive] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [zoom, setZoom] = useState(MAGNIFIER_MIN_ZOOM)
  const [focus, setFocus] = useState<MagnifierPoint>({
    x: contentWidth / 2,
    y: contentHeight / 2,
  })

  const lens = lensTopLeft(focus, stage)
  const transform = magnifiedTransform(focus, stage, zoom)

  function toIntrinsicPoint(clientX: number, clientY: number): MagnifierPoint | null {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return null
    return clampFocus({
      x: ((clientX - rect.left) / rect.width) * contentWidth,
      y: ((clientY - rect.top) / rect.height) * contentHeight,
    }, stage)
  }

  function followPointer(clientX: number, clientY: number) {
    if (pinned) return
    const point = toIntrinsicPoint(clientX, clientY)
    if (!point) return
    setFocus(point)
    setActive(true)
  }

  function adjustZoom(direction: 1 | -1) {
    setZoom(current => clampZoom(current + direction * MAGNIFIER_ZOOM_STEP))
    setActive(true)
  }

  function reset() {
    setZoom(MAGNIFIER_MIN_ZOOM)
    setPinned(false)
    setFocus({ x: contentWidth / 2, y: contentHeight / 2 })
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? MAGNIFIER_KEY_STEP * 4 : MAGNIFIER_KEY_STEP
    if (event.key === 'ArrowLeft') setFocus(f => moveFocus(f, -step, 0, stage))
    else if (event.key === 'ArrowRight') setFocus(f => moveFocus(f, step, 0, stage))
    else if (event.key === 'ArrowUp') setFocus(f => moveFocus(f, 0, -step, stage))
    else if (event.key === 'ArrowDown') setFocus(f => moveFocus(f, 0, step, stage))
    else if (event.key === '+' || event.key === '=') adjustZoom(1)
    else if (event.key === '-' || event.key === '_') adjustZoom(-1)
    else if (event.key === 'Enter' || event.key === ' ') setPinned(value => !value)
    else if (event.key === 'Home') reset()
    else if (event.key === 'Escape') {
      if (pinned) setPinned(false)
      else if (active) setActive(false)
      else return
    } else return
    event.preventDefault()
    event.stopPropagation()
    setActive(true)
    if (event.key === 'Escape' && !pinned) setActive(false)
  }

  const percent = {
    lensLeft: (lens.x / contentWidth) * 100,
    lensTop: (lens.y / contentHeight) * 100,
    lensWidth: (stage.lensSize / contentWidth) * 100,
    lensHeight: (stage.lensSize / contentHeight) * 100,
    innerLeft: ((transform.translateX - lens.x) / stage.lensSize) * 100,
    innerTop: ((transform.translateY - lens.y) / stage.lensSize) * 100,
    innerWidth: ((contentWidth * transform.scale) / stage.lensSize) * 100,
    crossLeft: (clampFocus(focus, stage).x / contentWidth) * 100,
    crossTop: (clampFocus(focus, stage).y / contentHeight) * 100,
  }

  return (
    <div className="magnifier">
      <div
        ref={stageRef}
        className="magnifier-stage"
        role="group"
        aria-label={label}
        aria-roledescription="figure magnifier"
        aria-describedby={instructionsId}
        tabIndex={0}
        data-active={active}
        data-pinned={pinned}
        onMouseEnter={event => followPointer(event.clientX, event.clientY)}
        onMouseMove={event => followPointer(event.clientX, event.clientY)}
        onMouseLeave={() => { if (!pinned) setActive(false) }}
        onClick={event => {
          const point = toIntrinsicPoint(event.clientX, event.clientY)
          if (point && !pinned) setFocus(point)
          setPinned(value => !value)
          setActive(true)
        }}
        onKeyDown={handleKeyDown}
        onFocus={() => setActive(true)}
        onBlur={() => { if (!pinned) setActive(false) }}
        onTouchStart={event => {
          const touch = event.touches[0]
          if (!touch) return
          setPinned(false)
          followPointer(touch.clientX, touch.clientY)
        }}
        onTouchMove={event => {
          const touch = event.touches[0]
          if (touch) followPointer(touch.clientX, touch.clientY)
        }}
        onTouchEnd={() => { setPinned(true); setActive(true) }}
      >
        {children}
        {active && (
          <>
            <span
              className="magnifier-crosshair"
              aria-hidden="true"
              style={{
                left: `${percent.crossLeft}%`,
                top: `${percent.crossTop}%`,
              }}
            />
            <div
              className="magnifier-lens"
              data-testid="magnifier-lens"
              aria-hidden="true"
              style={{
                left: `${percent.lensLeft}%`,
                top: `${percent.lensTop}%`,
                width: `${percent.lensWidth}%`,
                height: `${percent.lensHeight}%`,
              }}
            >
              <div
                className="magnifier-lens-content"
                style={{
                  left: `${percent.innerLeft}%`,
                  top: `${percent.innerTop}%`,
                  width: `${percent.innerWidth}%`,
                }}
              >
                {children}
              </div>
              <span className="magnifier-lens-mark" />
            </div>
          </>
        )}
      </div>
      <div className="magnifier-controls">
        <button
          type="button"
          className="icon-button small"
          aria-label="Zoom out"
          disabled={zoom <= MAGNIFIER_MIN_ZOOM}
          onClick={() => adjustZoom(-1)}
        >
          <Minus size={14} />
        </button>
        <output className="magnifier-readout" aria-live="polite">
          {zoom.toFixed(1)}×{pinned ? ' · pinned' : ''}
        </output>
        <button
          type="button"
          className="icon-button small"
          aria-label="Zoom in"
          disabled={zoom >= clampZoom(Number.POSITIVE_INFINITY)}
          onClick={() => adjustZoom(1)}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="icon-button small"
          aria-label={pinned ? 'Release pinned lens' : 'Pin lens'}
          aria-pressed={pinned}
          onClick={() => { setPinned(value => !value); setActive(true) }}
        >
          <Pin size={14} />
        </button>
        <button
          type="button"
          className="icon-button small"
          aria-label="Reset inspection"
          onClick={reset}
        >
          <RotateCcw size={14} />
        </button>
        <p id={instructionsId} className="magnifier-instructions">
          <Crosshair size={12} aria-hidden="true" />
          Hover or focus to magnify. Click or Enter pins the lens, Escape
          releases it, arrow keys move it, and +/− adjust zoom.
        </p>
      </div>
    </div>
  )
}
