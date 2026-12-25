import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'

interface ErrorBoundaryProps {
  children: ReactNode
  /** 当 resetKey 变化（如路由切换）时自动重置错误边界状态 */
  resetKey?: string | number
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'unexpected_render_error',
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' })
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary] Uncaught UI render error:', {
      name: error?.name,
      message: error?.message,
      componentStack: info?.componentStack,
    })
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="px-4 py-12">
          <div role="alert" className="mx-auto max-w-lg space-y-4 rounded-xl border bg-card p-6 text-card-foreground shadow-(--shadow-card)">
            <div className="space-y-1">
              <h1 className="text-lg font-semibold">页面渲染出现异常</h1>
              <p className="text-sm text-muted-foreground">
                当前视图未能正常加载，可点击重试恢复或刷新页面。
              </p>
              {this.state.errorMessage && (
                <p className="break-all font-mono text-xs text-destructive">{this.state.errorMessage}</p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={this.handleReset}>
                重试当前视图
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>
                刷新页面
              </Button>
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
