import { useId, isValidElement, cloneElement, type ReactElement, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

interface EmptyStateProps {
  icon: LucideIcon
  title: string
  description: string
  /** Optional CTA element (e.g. a Button or link) rendered below the copy */
  action?: ReactNode
  className?: string
}

/**
 * Honest empty state: acknowledge + explain + action.
 * Replaces the "eternal skeleton" stub pattern (RC-STUBS).
 */
export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  const descId = useId()
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/60 px-6 py-12 text-center',
        className,
      )}
    >
      <div className="flex size-12 items-center justify-center rounded-xl bg-muted">
        <Icon className="size-6 text-muted-foreground" aria-hidden="true" />
      </div>
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      <p id={descId} className="max-w-[48ch] text-sm leading-relaxed text-muted-foreground">{description}</p>
      {action && (
        <div className="mt-2">
          {isValidElement(action)
            ? cloneElement(action as ReactElement<Record<string, unknown>>, { 'aria-describedby': descId })
            : action}
        </div>
      )}
    </div>
  )
}
