import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

interface TableSkeletonProps {
  /** 占位行数，默认 5 */
  rows?: number
  /** 列数，默认 5 */
  columns?: number
}

/**
 * 表格页统一加载占位，按列数渲染多列单元格条带，贴合真实数据表轮廓。
 */
export function TableSkeleton({ rows = 5, columns = 5 }: TableSkeletonProps) {
  const safeCols = Math.max(2, Math.min(8, columns))
  return (
    <div aria-busy="true" role="status" className="rounded-xl border bg-card p-4 shadow-(--shadow-card)">
      <span className="sr-only">加载中</span>
      <div
        className="grid gap-3 border-b pb-3"
        style={{ gridTemplateColumns: `repeat(${safeCols}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: safeCols }, (_, col) => (
          <Skeleton key={col} className="h-4 w-3/4" />
        ))}
      </div>
      <div className="divide-y divide-border/70">
        {Array.from({ length: rows }, (_, row) => (
          <div
            key={row}
            className="grid items-center gap-3 py-3.5"
            style={{
              gridTemplateColumns: `repeat(${safeCols}, minmax(0, 1fr))`,
              opacity: Math.max(0.35, 1 - row * 0.12),
            }}
          >
            {Array.from({ length: safeCols }, (_, col) => (
              <Skeleton
                key={col}
                className={cn('h-4', col === 0 ? 'w-4/5' : col === safeCols - 1 ? 'w-1/2' : 'w-full')}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function CardGridSkeleton({
  count = 6,
  className,
}: {
  count?: number
  className?: string
}) {
  return (
    <div
      aria-busy="true"
      role="status"
      className={cn('grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6', className)}
    >
      <span className="sr-only">加载统计卡片中</span>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="rounded-xl border bg-card px-4 py-4 shadow-(--shadow-card)"
          style={{ opacity: Math.max(0.45, 1 - i * 0.08) }}
        >
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="mt-3 h-7 w-20" />
        </div>
      ))}
    </div>
  )
}
