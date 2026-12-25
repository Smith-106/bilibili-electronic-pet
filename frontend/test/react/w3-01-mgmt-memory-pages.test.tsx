import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AuthProvider } from '@/components/providers/auth-provider'

const mockApi = vi.hoisted(() => ({
  getKnowledgeEntries: vi.fn(),
  createKnowledgeEntry: vi.fn(),
  disableKnowledgeEntry: vi.fn(),
  getStyleProfile: vi.fn(),
  setStyleProfile: vi.fn(),
  getRoleProfile: vi.fn(),
  setRoleProfile: vi.fn(),
  getComments: vi.fn(),
  getComment: vi.fn(),
  getMemorySpaces: vi.fn(),
  getMemorySpaceItems: vi.fn(),
  createMemorySpace: vi.fn(),
  upsertMemoryItem: vi.fn(),
  deleteMemoryItem: vi.fn(),
  getMemoryGrants: vi.fn(),
  grantMemorySpaceAccess: vi.fn(),
  revokeMemoryGrant: vi.fn(),
  getMemoryIdentityLinks: vi.fn(),
  linkMemoryIdentity: vi.fn(),
}))

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('@/lib/admin-api', () => ({
  createAdminApi: () => mockApi,
  logoutAdminSession: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('sonner', () => ({
  toast: mockToast,
}))

import { KnowledgePage } from '@/pages/knowledge-page'
import { ProfilesPage } from '@/pages/profiles-page'
import { QueryPage } from '@/pages/query-page'
import { MemoryPage } from '@/pages/memory-page'

function renderPage(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const originalScrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  vi.clearAllMocks()
  Object.values(mockApi).forEach((fn) => fn.mockResolvedValue({ ok: true, items: [] }))
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  Element.prototype.scrollIntoView = originalScrollIntoView
})

describe('W3-01 — KnowledgePage (知识库管理)', () => {
  it('validates & creates knowledge entry, filters by keyword, and disables entry via AlertDialog', async () => {
    mockApi.getKnowledgeEntries.mockResolvedValue({
      ok: true,
      items: [
        {
          id: 11,
          category: 'faq',
          title: '投喂指令说明',
          content: '评论中提及投喂或点心即可触发宠物互动回应。',
          enabled: true,
          updated_at: '2026-12-25T09:00:00.000Z',
        },
        {
          id: 12,
          category: 'policy',
          title: '旧版合规规则',
          content: '已被新版本替代的历史条目。',
          enabled: false,
          updated_at: '2026-12-20T09:00:00.000Z',
        },
      ],
    })
    mockApi.createKnowledgeEntry.mockResolvedValue({
      ok: true,
      item: { id: 13, category: 'persona', title: '口癖说明', content: '句尾偶尔使用颜文字', enabled: true, updated_at: null },
    })
    mockApi.disableKnowledgeEntry.mockResolvedValue({
      ok: true,
      item: { id: 11, category: 'faq', title: '投喂指令说明', content: '...', enabled: false, updated_at: null },
    })

    renderPage(<KnowledgePage />)

    expect(await screen.findByText('投喂指令说明')).toBeTruthy()
    expect(screen.getByText('旧版合规规则')).toBeTruthy()

    // Empty submit triggers inline validation without calling API
    fireEvent.click(screen.getByRole('button', { name: /创建知识条目/ }))
    expect(screen.getByRole('alert').textContent).toContain('请完整填写分类、标题和知识内容')
    expect(mockApi.createKnowledgeEntry).not.toHaveBeenCalled()

    // Fill create form & submit
    fireEvent.change(screen.getByLabelText('分类 (category)'), { target: { value: 'persona' } })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '口癖说明' } })
    fireEvent.change(screen.getByLabelText('知识内容'), { target: { value: '句尾偶尔使用颜文字' } })
    fireEvent.click(screen.getByRole('button', { name: /创建知识条目/ }))

    await waitFor(() => {
      expect(mockApi.createKnowledgeEntry).toHaveBeenCalledWith({
        category: 'persona',
        title: '口癖说明',
        content: '句尾偶尔使用颜文字',
        enabled: true,
      })
    })
    expect(mockToast.success).toHaveBeenCalledWith('知识条目创建成功')

    // Disable entry 11 requires AlertDialog confirmation
    fireEvent.click(screen.getByRole('button', { name: '停用知识条目 投喂指令说明' }))
    expect(await screen.findByText('停用知识条目？')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认停用' }))

    await waitFor(() => {
      expect(mockApi.disableKnowledgeEntry).toHaveBeenCalledWith(11)
    })
    expect(mockToast.success).toHaveBeenCalledWith('知识条目已停用')

    // Keyword filter narrows table
    fireEvent.change(screen.getByLabelText('关键词搜索'), { target: { value: '旧版合规' } })
    expect(screen.queryByText('投喂指令说明')).toBeNull()
    expect(screen.getByText('旧版合规规则')).toBeTruthy()
  })
})

describe('W3-01 — ProfilesPage (风格与角色配置)', () => {
  it('loads presets, tracks dirty state, resets draft, and saves style & role profiles', async () => {
    mockApi.getStyleProfile.mockResolvedValue({
      ok: true,
      style_profile: 'auto',
      preset_profiles: ['auto', 'empathy', 'meme', 'normal'],
    })
    mockApi.getRoleProfile.mockResolvedValue({
      ok: true,
      role_profile: 'default',
      preset_profiles: ['auto', 'default', 'comfort', 'playful'],
    })
    mockApi.setStyleProfile.mockResolvedValue({ ok: true, style_profile: 'empathy' })
    mockApi.setRoleProfile.mockResolvedValue({ ok: true, role_profile: 'comfort' })

    renderPage(<ProfilesPage />)

    expect(await screen.findByRole('group', { name: '当前生效回复风格: 自动适配' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '当前生效角色档案: 标准伴宠' })).toBeTruthy()

    const saveStyleBtn = screen.getByRole('button', { name: '保存风格配置' }) as HTMLButtonElement
    const saveRoleBtn = screen.getByRole('button', { name: '保存角色配置' }) as HTMLButtonElement
    expect(saveStyleBtn.disabled).toBe(true)
    expect(saveRoleBtn.disabled).toBe(true)

    // Pick empathy style -> becomes dirty, can reset, then pick again and save
    const empathyOption = screen.getByRole('radio', { name: /共情陪伴/ })
    fireEvent.click(empathyOption)
    expect(saveStyleBtn.disabled).toBe(false)
    expect(screen.getByText('未保存更改')).toBeTruthy()

    const resetBtns = screen.getAllByRole('button', { name: /恢复当前值/ })
    fireEvent.click(resetBtns[0])
    expect(saveStyleBtn.disabled).toBe(true)

    fireEvent.click(empathyOption)
    fireEvent.click(saveStyleBtn)
    await waitFor(() => {
      expect(mockApi.setStyleProfile).toHaveBeenCalledWith('empathy')
    })
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('共情陪伴'))

    // Pick comfort role & save
    fireEvent.click(screen.getByRole('radio', { name: /治愈安抚/ }))
    fireEvent.click(saveRoleBtn)
    await waitFor(() => {
      expect(mockApi.setRoleProfile).toHaveBeenCalledWith('comfort')
    })
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('治愈安抚'))
  })
})

describe('W3-01 — QueryPage (评论与任务检索)', () => {
  it('searches comments, paginates, and inspects single comment with linked reply jobs', async () => {
    mockApi.getComments.mockResolvedValue({
      ok: true,
      total: 35,
      items: [
        {
          id: 1,
          platform: 'bilibili',
          canonical_comment_id: 'bilibili:rpid-1001',
          comment_id: 'rpid-1001',
          video_id: 'BV1xx411c7mD',
          user_id: 'u-7788',
          content: '这个电子宠物好可爱呀！',
          parent_id: null,
          route_context: { platform: 'bilibili', container_id: 'BV1xx411c7mD', user_id: 'u-7788' },
          created_at: '2026-12-25T08:00:00.000Z',
        },
      ],
    })
    mockApi.getComment.mockResolvedValue({
      ok: true,
      comment: {
        id: 1,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:rpid-1001',
        comment_id: 'rpid-1001',
        video_id: 'BV1xx411c7mD',
        user_id: 'u-7788',
        content: '这个电子宠物好可爱呀！',
        parent_id: null,
        route_context: { platform: 'bilibili', container_id: 'BV1xx411c7mD', user_id: 'u-7788' },
        created_at: '2026-12-25T08:00:00.000Z',
      },
      jobs: [
        {
          id: 501,
          comment_id: 'rpid-1001',
          canonical_comment_id: 'bilibili:rpid-1001',
          status: 'published',
          reply_text: '谢谢夸奖呀，我会一直陪着你~',
          style_profile: 'empathy',
          role_profile: 'comfort',
          role_card_key: 'doro',
          force_long: false,
          platform: 'bilibili',
          created_at: '2026-12-25T08:01:00.000Z',
          updated_at: '2026-12-25T08:02:00.000Z',
          comment_content: '这个电子宠物好可爱呀！',
        },
      ],
    })

    renderPage(<QueryPage />)

    expect(await screen.findByText('这个电子宠物好可爱呀！')).toBeTruthy()

    // Click inspect row -> loads comment detail and linked reply job
    fireEvent.click(screen.getByRole('button', { name: '查看评论 rpid-1001 详情' }))
    await waitFor(() => {
      expect(mockApi.getComment).toHaveBeenCalledWith('rpid-1001')
    })
    expect(await screen.findByText('谢谢夸奖呀，我会一直陪着你~')).toBeTruthy()
    expect(screen.getByText('关联回复任务（1）')).toBeTruthy()

    // Submit multi-field search
    fireEvent.change(screen.getByLabelText('视频 / 容器 ID'), { target: { value: 'BV1xx411c7mD' } })
    fireEvent.change(screen.getByLabelText('用户 ID'), { target: { value: 'u-7788' } })
    fireEvent.change(screen.getByLabelText('关键词'), { target: { value: '可爱' } })
    fireEvent.click(screen.getByRole('button', { name: /检索评论/ }))

    await waitFor(() => {
      expect(mockApi.getComments).toHaveBeenLastCalledWith(
        expect.objectContaining({
          limit: 20,
          offset: 0,
          video_id: 'BV1xx411c7mD',
          user_id: 'u-7788',
          q: '可爱',
        }),
      )
    })

    // Pagination -> 下一页 requests offset=20
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
    await waitFor(() => {
      expect(mockApi.getComments).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 20 }),
      )
    })
  })

  it('validates empty direct lookup and displays error banner on comment_not_found', async () => {
    mockApi.getComments.mockResolvedValue({ ok: true, total: 0, items: [] })
    mockApi.getComment.mockRejectedValue(new Error('comment_not_found'))

    renderPage(<QueryPage />)

    fireEvent.click(screen.getByRole('button', { name: /精确查询/ }))
    expect(screen.getByRole('alert').textContent).toContain('请输入评论 ID')

    fireEvent.change(screen.getByLabelText('评论 ID (comment_id)'), { target: { value: 'missing-404' } })
    fireEvent.click(screen.getByRole('button', { name: /精确查询/ }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('目标评论不存在或已被删除')
  })
})

describe('W3-01 — MemoryPage Grants & IdentityLinks panels', () => {
  it('manages space grants (list, grant with access_level, revoke with grantId+spaceId) and identity links with 409 conflict handling', async () => {
    mockApi.getMemorySpaces.mockResolvedValue({
      ok: true,
      items: [
        { id: 1, space_key: 'op:alpha', space_type: 'operator', title: 'Alpha Space', summary: '主空间', created_at: null, updated_at: null },
      ],
    })
    mockApi.getMemorySpaceItems.mockResolvedValue({ ok: true, items: [] })
    mockApi.getMemoryGrants.mockResolvedValue({
      ok: true,
      items: [
        {
          id: 77,
          space_id: 1,
          subject_type: 'operator',
          subject_id: 'op-alice',
          access_level: 'write',
          created_at: '2026-12-25T08:00:00.000Z',
          updated_at: '2026-12-25T08:30:00.000Z',
        },
      ],
    })
    mockApi.grantMemorySpaceAccess.mockResolvedValue({ ok: true, item: { id: 78 } })
    mockApi.revokeMemoryGrant.mockResolvedValue({ ok: true, deleted: true })
    mockApi.getMemoryIdentityLinks.mockResolvedValue({
      ok: true,
      items: [
        {
          id: 301,
          subject_type: 'user',
          subject_id: 'u-main-01',
          platform: 'bilibili',
          external_id: '99887766',
          display_name: '阿B小伙伴',
          created_at: '2026-12-24T12:00:00.000Z',
          updated_at: '2026-12-24T12:00:00.000Z',
        },
      ],
    })
    mockApi.linkMemoryIdentity
      .mockRejectedValueOnce(new Error('identity_link_conflict'))
      .mockResolvedValueOnce({ ok: true, item: { id: 302 } })

    const { container } = renderPage(<MemoryPage />)

    // Before selecting space, Grants prompts space selection; IdentityLinks already loaded
    expect(await screen.findByText('请先选择一个记忆空间以管理授权')).toBeTruthy()
    expect(screen.getByText('阿B小伙伴')).toBeTruthy()

    // Select space 1
    const spaceTrigger = container.querySelector('#item-space')
    expect(spaceTrigger).toBeTruthy()
    fireEvent.click(spaceTrigger!)
    fireEvent.click(await screen.findByRole('option', { name: /Alpha Space/ }))

    // Grants loaded for space 1
    await waitFor(() => {
      expect(mockApi.getMemoryGrants).toHaveBeenCalledWith({ space_id: 1 })
    })
    expect(await screen.findByText('读写 (write)')).toBeTruthy()

    // Grant access with strict admin level
    fireEvent.change(screen.getByLabelText('主体标识 (subject_id)', { selector: '#grant-subject-id' }), {
      target: { value: 'op-bob' },
    })
    const accessTrigger = container.querySelector('#grant-access-level')
    fireEvent.click(accessTrigger!)
    fireEvent.click(await screen.findByRole('option', { name: '管理 (admin)' }))
    fireEvent.click(screen.getByRole('button', { name: '添加授权' }))

    await waitFor(() => {
      expect(mockApi.grantMemorySpaceAccess).toHaveBeenCalledWith({
        space_id: 1,
        subject_type: 'operator',
        subject_id: 'op-bob',
        access_level: 'admin',
      })
    })
    expect(mockToast.success).toHaveBeenCalledWith('空间授权已生效')

    // Revoke existing grant 77 -> confirm AlertDialog -> calls revokeMemoryGrant(77, 1)
    fireEvent.click(screen.getByRole('button', { name: '撤销授权 operator:op-alice' }))
    expect(await screen.findByText('撤销空间授权？')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认撤销' }))

    await waitFor(() => {
      expect(mockApi.revokeMemoryGrant).toHaveBeenCalledWith(77, 1)
    })
    expect(mockToast.success).toHaveBeenCalledWith('空间授权已撤销')

    // Identity Link conflict (409 identity_link_conflict) -> surfaces humanized alert + toast
    fireEvent.change(screen.getByLabelText('外部账号 ID (external_id)'), { target: { value: '99887766' } })
    fireEvent.change(screen.getByLabelText('主体标识 (subject_id)', { selector: '#link-subject-id' }), {
      target: { value: 'u-other-02' },
    })
    fireEvent.change(screen.getByLabelText('展示名称（可选）'), { target: { value: '迁移账号' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定身份' }))

    const conflictAlert = await screen.findByRole('alert')
    expect(conflictAlert.textContent).toContain('该外部账号已绑定到其他主体')
    expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('该外部账号已绑定到其他主体'))

    // Enable allow_reassign checkbox and resubmit -> includes allow_reassign: true
    fireEvent.click(screen.getByRole('checkbox', { name: /允许覆盖已有绑定/ }))
    fireEvent.click(screen.getByRole('button', { name: '绑定身份' }))

    await waitFor(() => {
      expect(mockApi.linkMemoryIdentity).toHaveBeenLastCalledWith({
        platform: 'bilibili',
        external_id: '99887766',
        subject_type: 'user',
        subject_id: 'u-other-02',
        display_name: '迁移账号',
        allow_reassign: true,
      })
    })
    expect(mockToast.success).toHaveBeenCalledWith('跨平台身份绑定成功')
  })
})
