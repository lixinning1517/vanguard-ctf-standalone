import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AppProvider } from './store/AppStore'
import './styles.css'

const initialTheme = window.localStorage.getItem('vanguard-theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = initialTheme

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[vanguard-ui] render failed', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-fatal">
          <span className="app-loading-mark">V</span>
          <strong>界面发生了错误</strong>
          <p>{this.state.error.message || '未知错误'}</p>
          <button type="button" onClick={() => { this.setState({ error: null }); window.location.reload() }}>重新加载应用</button>
        </div>
      )
    }
    return this.props.children
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <AppProvider>
      <App />
    </AppProvider>
  </ErrorBoundary>,
)
