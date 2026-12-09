import { BookOpen } from 'lucide-react'
import { ComingSoonPage } from '@/components/coming-soon-page'

export function KnowledgePage() {
  return (
    <ComingSoonPage
      heading="知识库"
      icon={BookOpen}
      title="知识库功能建设中"
      description="该模块尚未上线。上线后将管理宠物回答所依赖的知识条目与引用来源。在此之前，可通过 Memory 管理维护记忆数据。"
      actionTo="/memory"
      actionLabel="前往 Memory 管理"
    />
  )
}
