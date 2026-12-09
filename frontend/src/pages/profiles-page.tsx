import { Settings } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function ProfilesPage() {
  return (
    <ComingSoonPage
      heading="风格配置"
      icon={Settings}
      title="风格配置功能建设中"
      description="该模块尚未上线。上线后将管理回复风格档案（语气、措辞偏好）。在此之前，可通过角色卡定义回复行为。"
      actionTo="/role-cards"
      actionLabel="前往角色卡管理"
    />
  )
}
