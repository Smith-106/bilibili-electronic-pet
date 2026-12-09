import { Search } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function AuditPage() {
  return (
    <ComingSoonPage
      heading="审计日志"
      icon={Search}
      title="审计日志功能建设中"
      description="该模块尚未上线。上线后将记录管理面板的关键操作（审批、删除、配置变更），便于回溯与合规审查。"
      actionTo="/"
      actionLabel="返回仪表盘"
    />
  )
}
