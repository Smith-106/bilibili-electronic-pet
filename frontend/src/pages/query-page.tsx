import { Filter } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function QueryPage() {
  return (
    <ComingSoonPage
      heading="查询"
      icon={Filter}
      title="高级查询功能建设中"
      description="该模块尚未上线。上线后将支持按条件组合检索评论与任务。在此之前，可在任务管理页按状态筛选。"
      actionTo="/jobs"
      actionLabel="前往任务管理"
    />
  )
}
