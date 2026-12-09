import type { LucideIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'

interface ComingSoonPageProps {
  heading: string
  icon: LucideIcon
  title: string
  description: string
  actionTo: string
  actionLabel: string
}

export function ComingSoonPage({
  heading,
  icon,
  title,
  description,
  actionTo,
  actionLabel,
}: ComingSoonPageProps) {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">{heading}</h1>
      <EmptyState
        icon={icon}
        title={title}
        description={description}
        action={
          <Button asChild variant="outline">
            <Link to={actionTo}>{actionLabel}</Link>
          </Button>
        }
      />
    </div>
  )
}
