import { toast } from 'sonner'

interface MutationErrorOptions {
  /** 重试回调。仅当操作幂等（重复执行结果一致）时提供 */
  retry?: () => void
  /** 重试按钮文案，默认"重试" */
  retryLabel?: string
  /** toast 停留时长，提供 action 时默认 8000ms */
  duration?: number
}

/** M-07: 机器码 → 人类文案映射。未知码兜底为可读说明，技术码仅 console.debug */
export const ERROR_TEXT: Record<string, string> = {
  // 通用与网络错误
  request_failed: '服务暂时不可用，请稍后重试',
  request_timeout: '请求超时，请检查网络或服务响应后重试',
  download_failed: '文件下载失败，请检查网络后重试',
  unexpected_html_response: '接口返回了非预期页面，请检查后端服务状态',
  client_error: '请求参数有误，请检查输入后重试',
  internal_error: '服务端处理异常，请稍后重试',
  payload_too_large: '提交的数据体积超出限制，请精简内容后重试',
  rate_limited: '请求过于频繁，请稍后再试',
  // 鉴权、会话与 CSRF
  unauthorized: '权限不足，请确认 API Key 或登录会话有效',
  forbidden: '权限不足，无法执行此操作',
  session_token_missing: '登录状态已失效，请重新登录',
  admin_session_revoked: '管理员会话已注销或被吊销，请重新登录',
  session_revoked: '当前会话已失效，请重新登录',
  invalid_csrf_origin: '请求来源校验未通过，请刷新页面后重试',
  csrf_rejected: '安全来源校验失败，请刷新当前管理页面后重试',
  admin_auth_unconfigured: '后端尚未配置管理员鉴权密钥，请检查服务端环境变量',
  admin_session_unavailable: '会话鉴权服务当前不可用，请联系管理员检查配置',
  companion_action_auth_unconfigured: '宠物动作鉴权尚未配置，请先在管理后台登录或完成配置',
  gateway_auth_unconfigured: '网关鉴权尚未配置，请检查服务端安全设置',
  comment_ingress_auth_unconfigured: '评论接入鉴权尚未配置，请检查服务端设置',
  missing_signature: '缺少请求签名，无法通过安全校验',
  invalid_signature: '请求签名无效，请检查密钥配置',
  timestamp_out_of_window: '请求时间戳超出允许窗口，请检查系统时钟同步',
  replay_detected: '检测到重复重放请求，已拒绝执行',
  // 资源与约束冲突
  not_found: '目标资源不存在或已被删除',
  record_not_found: '目标记录不存在或已被删除',
  validation_error: '输入内容不符合要求，请检查后重试',
  invalid_payload: '提交数据格式无效，请检查表单内容后重试',
  conflict: '操作冲突，目标状态已被其他操作变更',
  duplicate: '记录已存在，请勿重复创建',
  foreign_key_constraint_failed: '关联对象不存在或已被删除，无法完成操作',
  // 平台与合规控制
  compliance_mode_passive: '当前处于被动合规模式，禁止主动外发或写操作',
  platform_not_configured: '该平台尚未完成凭据或接入配置，无法启用',
  platform_invalid: '不支持的平台标识，请检查选择',
  platform_disabled: '目标平台已停用，请先启用平台连接',
  action_invalid: '不支持的宠物动作类型，请选择摸摸、喂食或唤醒',
  // 记忆权限与身份链接
  identity_link_conflict: '该外部账号已绑定到其他主体，请先核对现有身份链接',
  access_level_invalid: '访问权限级别无效，请选择系统支持的权限项',
  subject_pair_required: '请同时填写主体类型与主体标识',
  space_key_required: '记忆空间标识不能为空',
  space_id_invalid: '记忆空间 ID 格式无效',
  space_id_required: '请先选择有效的记忆空间',
  item_key_required: '记忆条目键名不能为空',
  item_id_invalid: '记忆条目 ID 格式无效',
  memory_item_not_found: '目标记忆条目不存在或已被删除',
  subject_type_required: '主体类型不能为空',
  subject_id_required: '主体标识不能为空',
  grant_id_invalid: '授权记录 ID 格式无效',
  memory_grant_not_found: '目标授权记录不存在或已被撤销',
  external_id_required: '外部平台账号标识不能为空',
  // 知识库与配置模板
  category_required: '知识分类不能为空',
  title_required: '知识标题不能为空',
  content_required: '知识内容不能为空',
  knowledge_not_found: '目标知识条目不存在或已被删除',
  invalid_style_profile: '所选风格配置无效，请重新选择预设方案',
  invalid_role_profile: '所选角色配置无效，请重新选择预设方案',
  role_card_key_required: '角色卡标识不能为空',
  role_card_name_required: '角色卡名称不能为空',
  role_card_not_found: '目标角色卡不存在或已被删除',
  // B 站集成与任务审批
  bvid_required: '请输入视频 BVID',
  invalid_poll_enabled: '轮询开关参数无效',
  invalid_bvid_format: 'BVID 格式不正确（示例：BV1xx411c7mD）',
  invalid_video_id: '视频 ID 格式无效',
  video_not_found: '目标视频不存在或已被删除',
  bilibili_not_configured: 'B 站集成尚未完成配置，请先配置有效凭证',
  bilibili_sync_failed: 'B 站评论同步失败，请检查凭证有效性及网络状态',
  name_required: '凭证名称不能为空',
  sessdata_required: 'SESSDATA 不能为空',
  bili_jct_required: 'bili_jct 不能为空',
  buvid3_required: 'buvid3 不能为空',
  invalid_expires_at: '过期时间格式无效，请重新选择',
  invalid_credential_id: '凭证 ID 格式无效',
  credential_not_found: '目标凭证不存在或已被删除',
  comment_not_found: '目标评论不存在或已被删除',
  job_not_found: '目标任务不存在或已被删除',
  job_ids_required: '请至少选择一个任务后再执行批量操作',
  job_status_not_approvable: '当前任务状态不支持审批，请刷新列表确认状态',
  empty_reply_text: '回复内容为空，无法执行审批发布',
  approve_publish_failed: '审批发布执行失败，请检查发布通道状态后重试',
}

/** 将 sanitizeErrorDetail 输出的机器码转为人类可读文案（保留中文上下文，并避免重复“操作失败：操作失败”） */
export function humanizeErrorCode(message: string): string {
  // message 格式如 "审批失败：request_failed。请确认..."
  // 提取裸机器码（全小写+下划线+数字的 token）
  const replaced = message.replace(/\b([a-z][a-z0-9_]*(?::[a-z0-9_]+)*)\b/g, (match) => {
    if (ERROR_TEXT[match]) return ERROR_TEXT[match]
    // 非映射码：若形如机器码（含下划线且非中文语境常见词）则替换为可读兜底
    if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(match)) {
      console.debug('[feedback] unmapped error code:', match)
      return '请求处理异常'
    }
    return match // 非机器码文本原样保留
  })

  // 防止出现 “操作失败：操作失败” 或 “操作失败: 操作失败” 等重复措辞
  return replaced.replace(/操作失败\s*[:：]\s*操作失败/g, '操作失败')
}

/**
 * mutation 失败统一反馈（Theme B 约定）：
 * - 幂等操作：传 retry → 渲染 action 按钮，8s 决策窗口
 * - 非幂等操作：不传 retry → 纯文字指引（message 内须含 how-to-fix）
 * - M-07: 消息统一经 humanizeErrorCode 映射，机器码不直接展示给用户
 */
export function toastMutationError(message: string, options: MutationErrorOptions = {}) {
  const { retry, retryLabel = '重试', duration } = options
  const humanMessage = humanizeErrorCode(message)
  if (retry) {
    toast.error(humanMessage, {
      duration: duration ?? 8000,
      action: { label: retryLabel, onClick: retry },
    })
  } else {
    toast.error(humanMessage)
  }
}
