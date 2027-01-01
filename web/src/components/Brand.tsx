import custEmblemUrl from '../assets/cust-emblem.svg'

export function VanguardMark({ size = 28 }: { size?: number }) {
  return (
    <img
      src={custEmblemUrl}
      width={size}
      height={size}
      alt="长春理工大学校徽"
      className="cust-emblem-img"
      draggable={false}
    />
  )
}

// Each contour interpolates from the summit to the foothills.
export function Summit() {
  return (
    <svg className="summit" viewBox="0 0 500 164" fill="none" aria-hidden>
      <defs>
        <linearGradient id="ridge">
          <stop stopColor="currentColor" stopOpacity="0" />
          <stop offset=".28" stopColor="currentColor" />
          <stop offset=".72" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <circle cx="250" cy="82" r="58" fill="currentColor" opacity=".07" />
      <g stroke="url(#ridge)" strokeWidth=".9">
        {Array.from({ length: 23 }, (_, i) => {
          const t = i / 22
          const h = 1 - t
          return <path key={i} opacity={.78 - t * .7}
            d={`M0 ${104 + i * 1.4} Q53 ${116 + i} 113 ${79 + i * 3}
              C154 ${53 + i * 4} 172 ${124 + i * .7} ${239 - 25 * t} ${69 + i * 3.4}
              S${286 + 12 * t} ${29 + i * 5.7} ${333 + 34 * t} ${72 + i * 3.4}
              S401 ${62 + i * 4} 456 ${93 + i * 2} L500 ${132 - h * 27}`} />
        })}
      </g>
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M117 40h8m-4-4v8m248-14h6m-3-3v6m35 26h8m-4-4v8M70 74h5m-2.5-2.5v5" opacity=".48" />
      </g>
    </svg>
  )
}
