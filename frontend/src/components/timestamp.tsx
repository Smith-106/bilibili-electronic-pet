import { formatIsoDateTime, timeAgo } from '@/lib/utils'

export function Timestamp({ value }: { value: string | null | undefined }) {
  const ago = timeAgo(value)
  const full = formatIsoDateTime(value)

  if (!ago) return <span className="tabular-nums text-muted-foreground">{full}</span>
  return (
    <time
      dateTime={value || undefined}
      className="tabular-nums text-muted-foreground"
      title={full}
    >
      {ago}
    </time>
  )
}
