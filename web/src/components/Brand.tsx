export function VanguardMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="currentColor" aria-hidden>
      <path d="M0 4h8.8l8.5 16.2-4.4 8.2z" />
      <path d="M12.9 28.4 25.3 4H32L19.5 28.4z" fill="var(--accent)" />
      <path d="M12.4 4h9.2L17 12.9z" fill="var(--accent)" />
    </svg>
  )
}

// Each contour interpolates from the summit to the foothills.
export function Summit() {
  return (
    <svg className="summit" viewBox="0 0 500 164" fill="none" aria-hidden>
      <defs>
        <linearGradient id="ridge">
          <stop stopColor="currentColor" stopOpacity="0" />
          <stop offset=".32" stopColor="currentColor" />
          <stop offset=".68" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <circle cx="210" cy="75" r="52" fill="currentColor" opacity=".085" />
      <g stroke="url(#ridge)" strokeWidth=".9">
        {Array.from({ length: 23 }, (_, i) => {
          const t = i / 22
          const h = 1 - t
          return <path key={i} opacity={.86 - t * .78}
            d={`M0 ${104 + i * 1.4} Q53 ${116 + i} 113 ${79 + i * 3}
              C154 ${53 + i * 4} 172 ${124 + i * .7} ${239 - 25 * t} ${69 + i * 3.4}
              S${286 + 12 * t} ${29 + i * 5.7} ${333 + 34 * t} ${72 + i * 3.4}
              S401 ${62 + i * 4} 456 ${93 + i * 2} L500 ${132 - h * 27}`} />
        })}
      </g>
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M289 34V7" strokeWidth="1.8" />
        <path d="M290 8q6-4 13-1t13 0v15q-6 3-13 0t-13 1z" fill="currentColor" />
        <path d="M117 40h8m-4-4v8m248-14h6m-3-3v6m35 26h8m-4-4v8M70 74h5m-2.5-2.5v5" opacity=".55" />
      </g>
    </svg>
  )
}
