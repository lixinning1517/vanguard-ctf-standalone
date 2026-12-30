import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import type { ToastMessage } from '../types'

export function Spinner({ size = 14, className = '' }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} className={`spin ${className}`} aria-hidden />
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'subtle'

export function Button({
  variant = 'secondary', size = 'md', loading = false, icon, children, className = '', disabled, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode
}) {
  return (
    <button
      type="button"
      className={`btn btn-${variant} btn-${size} ${className}`}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Spinner size={size === 'sm' ? 13 : 15} /> : icon}
      <span className="btn-label">{children}</span>
    </button>
  )
}

export function IconButton({
  label, variant = 'ghost', size = 'md', children, className = '', ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; variant?: 'ghost' | 'outline' | 'soft' | 'danger'; size?: 'sm' | 'md' }) {
  return (
    <button type="button" className={`icon-btn icon-btn-${variant} icon-btn-${size} ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  )
}

export function Field({ label, hint, error, required, children, className = '' }: {
  label: ReactNode; hint?: ReactNode; error?: string; required?: boolean; children: ReactNode; className?: string
}) {
  return (
    <label className={`field ${className}`}>
      {label ? <span className="field-label">{label}{required ? <span className="required">*</span> : null}</span> : null}
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  )
}

export function TextInput({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`input ${className}`} {...rest} />
}

export function TextArea({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`input textarea ${className}`} {...rest} />
}

export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`select-wrap ${className}`}>
      <select className="input select" {...rest}>{children}</select>
      <ChevronDown size={14} className="select-chevron" aria-hidden />
    </span>
  )
}

export function Modal({ title, description, onClose, children, footer, size = 'md', dismissible = true }: {
  title: ReactNode; description?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'; dismissible?: boolean
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) onClose()
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [onClose, dismissible])
  return createPortal(
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && dismissible) onClose() }}>
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : '对话框'}>
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          {dismissible ? (
            <IconButton label="关闭" size="sm" onClick={onClose}><X size={16} /></IconButton>
          ) : null}
        </header>
        <div className="modal-body" ref={bodyRef}>{children}</div>
        {footer ? <footer className="modal-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  )
}

export interface MenuItem {
  label: string
  icon?: ReactNode
  onSelect?: () => void
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  hint?: string
}

export function DropdownMenu({ trigger, items, align = 'right', className = '', ariaLabel = '更多操作' }: {
  trigger?: ReactNode; items: MenuItem[]; align?: 'left' | 'right'; className?: string; ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div className={`menu-anchor ${className}`} ref={rootRef} onClick={event => event.stopPropagation()}>
      <span onClick={() => setOpen(value => !value)}>
        {trigger ?? (
          <IconButton label={ariaLabel} size="sm" aria-expanded={open}>
            <MoreHorizontalIcon />
          </IconButton>
        )}
      </span>
      {open ? (
        <div className={`dropdown-menu align-${align}`} role="menu" onClick={event => event.stopPropagation()}>
          {items.map((item, index) => (
            <div key={item.label + index}>
              {item.separatorBefore ? <div className="menu-separator" /> : null}
              <button
                type="button"
                role="menuitem"
                className={`menu-item ${item.danger ? 'danger' : ''}`}
                disabled={item.disabled}
                title={item.hint}
                onClick={event => {
                  event.stopPropagation()
                  setOpen(false)
                  item.onSelect?.()
                }}
              >
                <span className="menu-icon">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function MoreHorizontalIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />
    </svg>
  )
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  )
}

export function Checkbox({ checked, onChange, label, hint, disabled }: {
  checked: boolean; onChange: (value: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean
}) {
  return (
    <label className={`checkbox-row ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
      <span className="checkbox-box"><Check size={12} /></span>
      <span className="checkbox-text">
        <span>{label}</span>
        {hint ? <small>{hint}</small> : null}
      </span>
    </label>
  )
}

export function SegmentedControl<T extends string>({ value, onChange, options, ariaLabel }: {
  value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string; icon?: ReactNode; title?: string }>; ariaLabel: string
}) {
  return (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map(option => (
        <button
          type="button"
          key={option.value}
          title={option.title || option.label}
          aria-pressed={option.value === value}
          className={option.value === value ? 'active' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.icon}{option.label ? <span>{option.label}</span> : null}
        </button>
      ))}
    </div>
  )
}

export function Alert({ kind = 'info', children, action }: { kind?: 'info' | 'warning' | 'error' | 'success'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`alert alert-${kind}`}>
      <span className="alert-icon">{kind === 'info' ? <Info size={16} /> : kind === 'success' ? <Check size={16} /> : <TriangleAlert size={16} />}</span>
      <div className="alert-content">{children}</div>
      {action ? <div className="alert-action">{action}</div> : null}
    </div>
  )
}

export function EmptyState({ icon, title, description, actions, compact = false }: {
  icon?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; compact?: boolean
}) {
  return (
    <div className={`empty-state ${compact ? 'compact' : ''}`}>
      {icon ? <div className="empty-icon">{icon}</div> : null}
      <div className="empty-title">{title}</div>
      {description ? <div className="empty-description">{description}</div> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </div>
  )
}

export function ConfirmDialog({ title, children, confirmLabel = '确认', danger, busy, onCancel, onConfirm, footerExtra }: {
  title: ReactNode; children: ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean
  onCancel: () => void; onConfirm: () => void; footerExtra?: ReactNode
}) {
  return (
    <Modal
      title={title}
      size="sm"
      onClose={onCancel}
      dismissible={!busy}
      footer={(
        <>
          {footerExtra}
          <Button variant="ghost" onClick={onCancel} disabled={busy}>取消</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    >
      <div className="confirm-content">{children}</div>
    </Modal>
  )
}

export function ToastViewport({ toasts, onDismiss }: { toasts: ToastMessage[]; onDismiss: (id: number) => void }) {
  return createPortal(
    <div className="toast-viewport" aria-live="polite">
      {toasts.map(toast => (
        <div key={toast.id} className={`toast toast-${toast.kind}`}>
          <span className="toast-dot" />
          <span className="toast-text">{toast.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => onDismiss(toast.id)}><X size={14} /></button>
        </div>
      ))}
    </div>,
    document.body,
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>
}
