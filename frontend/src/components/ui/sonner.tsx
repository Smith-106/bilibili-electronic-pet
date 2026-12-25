import type * as React from "react"
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useTheme } from "@/components/providers/theme-provider"
import { Toaster as Sonner, type ToasterProps } from "sonner"

/**
 * 项目主题 → sonner theme 映射。
 * sonner 原生仅支持 light/dark/system；护眼（sepia/eyecare）模式下映射为 light
 * 同时关闭 richColors 的硬编码亮白覆盖，改由项目语义 CSS tokens 驱动背景与文字对比度。
 */
const SONNER_THEME_MAP: Record<string, NonNullable<ToasterProps['theme']>> = {
  light: 'light',
  dark: 'dark',
  sepia: 'light',
  eyecare: 'light',
}

const Toaster = ({ richColors, style, toastOptions, ...props }: ToasterProps) => {
  const { theme } = useTheme()
  const isEyecare = theme === 'sepia' || (theme as string) === 'eyecare'
  const effectiveRichColors = isEyecare ? false : richColors

  const eyecareTokenVars: Record<string, string> = isEyecare
    ? {
        "--success-bg": "var(--badge-success-bg)",
        "--success-text": "var(--badge-success-fg)",
        "--success-border": "var(--border)",
        "--error-bg": "var(--badge-danger-bg)",
        "--error-text": "var(--badge-danger-fg)",
        "--error-border": "var(--border)",
        "--warning-bg": "var(--badge-warning-bg)",
        "--warning-text": "var(--badge-warning-fg)",
        "--warning-border": "var(--border)",
        "--info-bg": "var(--badge-info-bg)",
        "--info-text": "var(--badge-info-fg)",
        "--info-border": "var(--border)",
      }
    : {}

  return (
    <Sonner
      theme={SONNER_THEME_MAP[theme] ?? 'light'}
      richColors={effectiveRichColors}
      className={isEyecare ? "toaster toaster-eyecare group" : "toaster group"}
      icons={{
        success: <CircleCheckIcon className="size-4" aria-hidden="true" focusable="false" />,
        info: <InfoIcon className="size-4" aria-hidden="true" focusable="false" />,
        warning: <TriangleAlertIcon className="size-4" aria-hidden="true" focusable="false" />,
        error: <OctagonXIcon className="size-4" aria-hidden="true" focusable="false" />,
        loading: <Loader2Icon className="size-4 animate-spin" aria-hidden="true" focusable="false" />,
      }}
      toastOptions={{
        ...toastOptions,
        classNames: {
          ...toastOptions?.classNames,
          toast: isEyecare
            ? [
                "bg-popover text-popover-foreground border-border shadow-md",
                toastOptions?.classNames?.toast,
              ]
                .filter(Boolean)
                .join(" ")
            : toastOptions?.classNames?.toast,
        },
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          ...eyecareTokenVars,
          ...style,
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
