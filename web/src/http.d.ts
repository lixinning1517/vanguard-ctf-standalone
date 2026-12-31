interface Window {
  vanguardHttp: {
    request: (path: string, options?: RequestInit) => Promise<Response>
    Events: new (path: string) => EventSource
    legacyLink: () => string
  }
}
