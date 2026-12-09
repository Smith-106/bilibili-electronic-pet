import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'

interface ErrorBoundaryProps {
  children: ReactNode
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
        <div role="alert" className="mx-auto my-12 max-w-lg rounded-lg border bg-card p-6 text-card-foreground shadow-sm space-y-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">页面渲染出现异常</h2>
            <p className="text-sm text-muted-foreground">
              当前视图未能正常加载，可点击重试恢复或刷新页面。
            </p>
            {this.state.errorMessage && (
              <p className="text-xs font-mono text-destructive break-all">{this.state.errorMessage}</p>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={this.handleReset}>
              重试当前视图
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>
              刷新页面
            </Button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
