import { Link } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'

interface StatCardProps {
  label: string
  value: string | number
  hint?: string
  color?: string
  to?: string
  className?: string
  valueClassName?: string
}

export function StatCard({ label, value, hint, color, to, className, valueClassName }: StatCardProps) {
  const body = (
    <CardContent className="px-4 pb-3.5 pt-4">
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="truncate">{label}</span>
        {to && <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground/80 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />}
      </div>
      <div className={cn('mt-1.5 text-xl font-bold tabular-nums', color, valueClassName)}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </CardContent>
  )

  return (
    <Card
      role="group"
      aria-label={`${label}: ${value}`}
      className={cn(
        'py-0',
        to && 'group transition-[border-color,background-color] hover:border-primary/50 hover:bg-accent/35',
        className,
      )}
    >
      {to ? (
        <Link
          to={to}
          className="block rounded-xl focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          {body}
        </Link>
      ) : (
        body
      )}
    </Card>
  )
}
