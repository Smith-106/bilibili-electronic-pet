import { BarChart3 } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function DailyMetricsPage() {
  return (
    <ComingSoonPage
      heading="每日指标"
      icon={BarChart3}
      title="每日指标功能建设中"
      description="该模块尚未上线。上线后将按天汇总评论处理量、发布成功率等核心指标，帮助评估自动化流水线的健康度。"
      actionTo="/"
      actionLabel="返回仪表盘"
    />
  )
}
