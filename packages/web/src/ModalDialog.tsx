import { useEffect, useRef } from 'react'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

export interface ModalDialogProps {
  label: string
  scrimLabel: string
  className: string
  onClose: () => void
  children: React.ReactNode
}

/**
 * Modal layer with focus containment. Focus moves into the dialog on open,
 * Tab cycles inside it, Escape and the scrim close it, and focus returns to
 * the opener on close.
 */
export function ModalDialog({
  label,
  scrimLabel,
  className,
  onClose,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    const preferred = dialog?.querySelector<HTMLElement>('[data-autofocus]')
    const fallback = dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
    ;(preferred ?? fallback)?.focus()
    return () => { opener?.focus() }
  }, [])

  // Key handling is document-level because focus can legitimately fall back
  // to <body>, for example when the focused control disables itself; the
  // modal must still close on Escape and contain Tab in that state.
  useEffect(() => {
    function containKeys(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (!dialog) return
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      const current = document.activeElement
      if (!(current instanceof HTMLElement) || !dialog.contains(current)) {
        event.preventDefault()
        first.focus()
      } else if (event.shiftKey && current === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && current === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', containKeys)
    return () => document.removeEventListener('keydown', containKeys)
  }, [onClose])

  return (
    <div className="dialog-layer">
      <button
        type="button"
        className="dialog-scrim"
        aria-label={scrimLabel}
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className={className}
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        {children}
      </section>
    </div>
  )
}
