import { Network } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function GatewayPage() {
  return (
    <ComingSoonPage
      heading="网关"
      icon={Network}
      title="网关管理功能建设中"
      description="该模块尚未上线。上线后将展示网关事件流与转发配置，用于排查消息进出链路的问题。"
      actionTo="/"
      actionLabel="返回仪表盘"
    />
  )
}
